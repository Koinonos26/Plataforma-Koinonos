/**
 * Casos de uso de pagos.
 *
 * Reparto de responsabilidades:
 *   - El usuario (contexto RLS propio) contrata el plan y arranca el cobro:
 *     billing.checkout_plan y billing.payment_begin verifican dueño y montos.
 *   - Solo el contexto SYSTEM confirma: el retorno de Webpay, el webhook de
 *     Khipu y el cargo Oneclick llaman a billing.payment_settle después de
 *     verificar el resultado directamente con la pasarela (nunca con datos
 *     que trae el navegador).
 *   - Finanzas devuelve dinero: billing.payment_refund deja las Notas de
 *     Crédito 61 en la cola DTE.
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { withSystemContext } from "@/lib/db/jobs";
import { flag } from "@/lib/flags";
import { fieldCipher } from "@/lib/security/crypto";
import { payments as payCfg, plans, type PlanCode } from "@/config/koinonos.config";
import { quoteForPatient } from "@/modules/patient-portal/application/patient-service";
import {
  cardLast4,
  childBuyOrder,
  gatewaysForInstallment,
  gatewaysForPlan,
  khipuVerdict,
  newBuyOrder,
  oneclickUsername,
  oneclickVerdict,
  PaymentError,
  tbkUserAad,
  webpayVerdict,
  bciVerdict,
  type CheckoutGateway,
  type GatewayVerdict,
} from "../domain/payments";
import { GatewayHttpError, paymentGateways, type Json } from "../infrastructure/gateways";

export type UserCtx = RlsContext & { userId: string };

/** Lo que el navegador debe hacer para pagar. */
export type PaymentRedirect =
  | { kind: "form"; url: string; fields: Record<string, string> }
  | { kind: "link"; url: string }
  /** Bci Pagos: el navegador carga checkout.min.js del gateway y abre la página de pago. */
  | { kind: "mpgs"; host: string; sessionId: string }
  | { kind: "done"; status: "PAID" | "FAILED"; paymentId: string };

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const flagByGateway: Record<CheckoutGateway, "payments.webpay_plus" | "payments.oneclick" | "payments.khipu" | "payments.bci_pagos"> = {
  WEBPAY_PLUS: "payments.webpay_plus",
  ONECLICK: "payments.oneclick",
  KHIPU: "payments.khipu",
  BCI_PAGOS: "payments.bci_pagos",
};

async function gatewayEnabled(g: CheckoutGateway): Promise<boolean> {
  if (g === "BCI_PAGOS" && !paymentGateways().bciConfigured()) return false;
  return flag(flagByGateway[g]);
}

async function assertGatewayEnabled(g: CheckoutGateway) {
  if (!(await gatewayEnabled(g))) throw new PaymentError("GATEWAY_DISABLED");
}

/** Pasarelas que el portal muestra (activas y configuradas). */
export async function enabledGateways(candidates: CheckoutGateway[]): Promise<CheckoutGateway[]> {
  const out: CheckoutGateway[] = [];
  for (const g of candidates) if (await gatewayEnabled(g)) out.push(g);
  return out;
}

/** Las caídas o rechazos HTTP de la pasarela llegan al usuario como GATEWAY_ERROR. */
async function viaGateway<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    console.error("[payments] pasarela", e instanceof Error ? e.message : e);
    throw new PaymentError("GATEWAY_ERROR");
  }
}

/** Traduce las excepciones de la base a errores de dominio. */
function mapDbError(e: unknown): never {
  const msg = e instanceof Error ? e.message : "";
  if (/CHECKOUT_PLAN_ACTIVE/.test(msg)) throw new PaymentError("PLAN_ACTIVE");
  if (/PAYMENT_NOT_PAYABLE|PAYMENT_USE_ONECLICK/.test(msg)) throw new PaymentError("NOT_PAYABLE");
  if (/PAYMENT_FORBIDDEN|CHECKOUT_FORBIDDEN/.test(msg)) throw new PaymentError("NOT_FOUND");
  if (/REFUND_/.test(msg)) throw new PaymentError("REFUND_AMOUNT");
  throw e;
}

/* -------------------------------------------------------------------------- */
/* Checkout de un plan                                                         */
/* -------------------------------------------------------------------------- */

export const CheckoutInput = z.object({
  patientId: z.uuid(),
  plan: z.enum(Object.keys(plans) as [PlanCode, ...PlanCode[]]),
  gateway: z.enum(["WEBPAY_PLUS", "ONECLICK", "KHIPU", "BCI_PAGOS"]),
  alternative: z.boolean().default(false),
  /** Clave de idempotencia generada por el navegador (un clic = un checkout). */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
});

export async function checkoutPlan(ctx: UserCtx, raw: unknown): Promise<{ carePlanId: string; paymentId: string; redirect: PaymentRedirect }> {
  const i = CheckoutInput.parse(raw);
  if (!gatewaysForPlan(i.plan).includes(i.gateway)) throw new PaymentError("GATEWAY_NOT_ALLOWED");
  await assertGatewayEnabled(i.gateway);

  const [quote] = await quoteForPatient(ctx, i.patientId, [i.plan]);
  if (!quote) throw new PaymentError("NOT_FOUND");
  const def = plans[i.plan];
  const composition = i.alternative && "alternative" in def && def.alternative ? def.alternative.composition : def.composition;

  const created = await withRlsContext(ctx, async (tx) => {
    const triage = await tx.triageSession.findFirst({
      where: { patientId: i.patientId },
      orderBy: { completedAt: "desc" },
      select: { id: true, blockedPlans: true, checkoutBlocked: true },
    });
    if (triage?.checkoutBlocked || triage?.blockedPlans.includes(i.plan)) throw new PaymentError("PLAN_BLOCKED");
    try {
      const [r] = await tx.$queryRaw<{ care_plan_id: string; payment_id: string; amount_clp: number; reused: boolean }[]>`
        SELECT * FROM billing.checkout_plan(${i.patientId}::uuid, ${i.plan}, ${quote.listPriceClp}::int, ${quote.discountClp}::int,
          ${quote.d0CreditClp}::int, ${quote.netPriceClp}::int, ${quote.installments}::int[], ${JSON.stringify(composition)}::jsonb,
          ${quote.validityDays}::int, ${i.gateway}::billing."PaymentGateway", ${triage?.id ?? null}::uuid, ${i.idempotencyKey})`;
      return r!;
    } catch (e) {
      mapDbError(e);
    }
  });
  const redirect = await startPayment(ctx, created.payment_id, i.gateway);
  return { carePlanId: created.care_plan_id, paymentId: created.payment_id, redirect };
}

/* -------------------------------------------------------------------------- */
/* Iniciar el cobro de una cuota                                               */
/* -------------------------------------------------------------------------- */

interface PayableRow { id: string; amount_clp: number; status: string; installments: number; plan_code: string; installment_no: number }

export async function startPayment(ctx: UserCtx, paymentId: string, gateway: CheckoutGateway): Promise<PaymentRedirect> {
  await assertGatewayEnabled(gateway);
  const row = await withRlsContext(ctx, async (tx) => {
    // RLS: el pagador solo ve sus propias cuotas (payments_own).
    const own = await tx.$queryRaw<PayableRow[]>`
      SELECT p.id, p.amount_clp, p.status::text, c.installments::int, c.plan_code, p.installment_no::int
        FROM billing.payments p JOIN clinical_core.care_plans c ON c.id = p.care_plan_id
       WHERE p.id = ${paymentId}::uuid AND c.status <> 'CANCELLED'`;
    return own[0] ?? null;
  });
  if (!row) throw new PaymentError("NOT_FOUND");
  if (row.status !== "PENDING" && row.status !== "FAILED") throw new PaymentError("NOT_PAYABLE");
  const firstCheckout = row.installment_no === 1 && row.status === "PENDING";
  const allowed = firstCheckout ? gatewaysForPlan(row.plan_code as PlanCode) : gatewaysForInstallment(row.installments);
  if (!allowed.includes(gateway)) throw new PaymentError("GATEWAY_NOT_ALLOWED");

  const buyOrder = newBuyOrder();
  const begin = (tx: Prisma.TransactionClient, gatewayTx: string | null) =>
    tx.$executeRaw`SELECT billing.payment_begin(${paymentId}::uuid, ${gateway}::billing."PaymentGateway", ${buyOrder}, ${gatewayTx})`.catch(mapDbError);
  const gw = paymentGateways();

  if (gateway === "WEBPAY_PLUS") {
    await withRlsContext(ctx, (tx) => begin(tx, null));
    const t = await viaGateway(() => gw.webpayCreate({ buyOrder, sessionId: ctx.userId.slice(0, 36), amount: row.amount_clp, returnUrl: `${appUrl()}/api/pagos/webpay/retorno` }));
    await withRlsContext(ctx, (tx) => begin(tx, t.token));
    return { kind: "form", url: t.url, fields: { token_ws: t.token } };
  }

  if (gateway === "KHIPU") {
    await withRlsContext(ctx, (tx) => begin(tx, null));
    const k = await viaGateway(() => gw.khipuCreate({
      amount: row.amount_clp,
      subject: `Koinonos · Plan ${row.plan_code}${row.installments > 1 ? ` · cuota ${row.installment_no} de ${row.installments}` : ""}`,
      transactionId: buyOrder,
      notifyUrl: `${appUrl()}/api/webhooks/khipu`,
      returnUrl: `${appUrl()}/portal/pagos?resultado=pendiente`,
      cancelUrl: `${appUrl()}/portal/pagos?resultado=anulado`,
    }));
    await withRlsContext(ctx, (tx) => begin(tx, k.payment_id));
    return { kind: "link", url: k.payment_url };
  }

  if (gateway === "BCI_PAGOS") {
    // La orden en el gateway es la orden de compra: RETRIEVE ORDER la confirma.
    await withRlsContext(ctx, (tx) => begin(tx, buyOrder));
    const back = `${appUrl()}/api/pagos/bci/retorno?orden=${encodeURIComponent(buyOrder)}`;
    const b = await viaGateway(() => gw.bciCreateSession({
      orderId: buyOrder,
      amount: row.amount_clp,
      description: `Koinonos Plan ${row.plan_code}${row.installments > 1 ? ` cuota ${row.installment_no}/${row.installments}` : ""}`,
      returnUrl: back,
      cancelUrl: `${back}&cancelado=1`,
    }));
    return { kind: "mpgs", host: b.host, sessionId: b.sessionId };
  }

  // ONECLICK: con tarjeta activa se cobra de inmediato; sin tarjeta, primero se
  // inscribe. El cargo lo inicia SYSTEM (chargeOneclick).
  const card = await withRlsContext(ctx, (tx) => tx.cardInscription.findFirst({ where: { userId: ctx.userId, status: "ACTIVE" }, select: { id: true } }));
  if (!card) return startCardInscription(ctx, paymentId);
  const status = await chargeOneclick(paymentId);
  return { kind: "done", status: status === "PAID" ? "PAID" : "FAILED", paymentId };
}

/* -------------------------------------------------------------------------- */
/* Oneclick: inscripción de tarjeta                                            */
/* -------------------------------------------------------------------------- */

export async function startCardInscription(ctx: UserCtx, pendingPaymentId?: string): Promise<PaymentRedirect> {
  await assertGatewayEnabled("ONECLICK");
  const user = await withRlsContext(ctx, (tx) => tx.user.findUnique({ where: { id: ctx.userId }, select: { email: true } }));
  if (!user) throw new PaymentError("NOT_FOUND");
  const username = oneclickUsername(ctx.userId);
  const back = new URL(`${appUrl()}/api/pagos/oneclick/inscripcion`);
  if (pendingPaymentId) back.searchParams.set("pago", pendingPaymentId);
  const s = await viaGateway(() => paymentGateways().oneclickStart({ username, email: user.email, responseUrl: back.toString() }));
  await withRlsContext(ctx, (tx) => tx.$executeRaw`SELECT billing.card_inscription_start(${username}, ${s.token})`);
  return { kind: "form", url: s.url_webpay, fields: { TBK_TOKEN: s.token } };
}

/**
 * Retorno de la inscripción. Transbank devuelve TBK_TOKEN; la inscripción se
 * confirma con la API (PUT), nunca con datos del navegador. Si había una cuota
 * esperando, se cobra de inmediato.
 */
export async function finishCardInscription(token: string, pendingPaymentId: string | null): Promise<{ ok: boolean; payment?: "PAID" | "FAILED" }> {
  const known = await withSystemContext((tx) =>
    tx.cardInscription.findUnique({ where: { inscriptionToken: token }, select: { status: true, username: true } }),
  );
  if (!known) return { ok: false };
  if (known.status !== "PENDING") return { ok: known.status === "ACTIVE" };
  let r: Awaited<ReturnType<ReturnType<typeof paymentGateways>["oneclickFinish"]>>;
  try {
    r = await paymentGateways().oneclickFinish(token);
  } catch {
    r = { response_code: -96 };
  }
  const ok = r.response_code === 0 && typeof r.tbk_user === "string";
  const enc = ok ? await fieldCipher().encrypt(r.tbk_user!, tbkUserAad(known.username)) : null;
  await withSystemContext((tx) =>
    tx.$executeRaw`SELECT billing.card_inscription_finish(${token}, ${ok}, ${enc}, ${r.card_type ?? null}, ${cardLast4(r.card_number)}, ${r.response_code}::int)`,
  );
  if (!ok) return { ok: false };
  if (!pendingPaymentId) return { ok: true };
  return { ok: true, payment: (await chargeOneclick(pendingPaymentId)) === "PAID" ? "PAID" : "FAILED" };
}

export async function removeCard(ctx: UserCtx, cardId: string): Promise<void> {
  const card = await withRlsContext(ctx, (tx) =>
    tx.cardInscription.findFirst({ where: { id: cardId, userId: ctx.userId, status: "ACTIVE" }, select: { username: true, tbkUserEnc: true } }),
  );
  if (!card?.tbkUserEnc) throw new PaymentError("NO_CARD");
  const tbkUser = (await fieldCipher().decrypt(card.tbkUserEnc, tbkUserAad(card.username))).toString("utf8");
  try {
    await paymentGateways().oneclickDelete({ username: card.username, tbkUser });
  } catch (e) {
    // Si Transbank ya no la tiene, igual se da de baja aquí.
    if (!(e instanceof GatewayHttpError && e.status < 500)) throw new PaymentError("GATEWAY_ERROR");
  }
  await withRlsContext(ctx, (tx) => tx.$executeRaw`SELECT billing.card_inscription_remove(${cardId}::uuid)`);
}

/* -------------------------------------------------------------------------- */
/* Confirmaciones (contexto SYSTEM)                                            */
/* -------------------------------------------------------------------------- */

async function settle(paymentId: string, v: GatewayVerdict, gatewayTx: string | null, payload: Json): Promise<string> {
  return withSystemContext(async (tx) => {
    const [r] = await tx.$queryRaw<{ s: string }[]>`
      SELECT billing.payment_settle(${paymentId}::uuid, ${v.ok}, ${v.amount}::int, ${gatewayTx}, ${v.code}, ${JSON.stringify(payload)}::jsonb,
        ${[...payCfg.recurringRetryDays]}::int[]) AS s`;
    return r?.s ?? "?";
  });
}

interface LookupRow { id: string; amount_clp: number; status: string; buy_order: string | null; gateway_tx_id: string | null }
async function lookup(gateway: CheckoutGateway, buyOrder: string | null, gatewayTx: string | null): Promise<LookupRow | null> {
  return withSystemContext(async (tx) => {
    const r = await tx.$queryRaw<LookupRow[]>`SELECT * FROM billing.payment_lookup(${gateway}::billing."PaymentGateway", ${buyOrder}, ${gatewayTx})`;
    return r[0] ?? null;
  });
}

/**
 * Retorno de Webpay Plus. Casos según Transbank:
 *   - token_ws: flujo normal → commit (PUT) y se confirma con su respuesta.
 *   - TBK_TOKEN (+ TBK_ORDEN_COMPRA): el usuario anuló en el formulario.
 *   - Solo TBK_ORDEN_COMPRA: el formulario expiró.
 */
export async function handleWebpayReturn(p: { tokenWs?: string | null; tbkToken?: string | null; buyOrder?: string | null }): Promise<{ status: "PAID" | "FAILED" | "UNKNOWN"; paymentId?: string }> {
  const gw = paymentGateways();
  if (p.tokenWs) {
    const pay = await lookup("WEBPAY_PLUS", null, p.tokenWs);
    if (!pay) return { status: "UNKNOWN" };
    if (pay.status === "PAID") return { status: "PAID", paymentId: pay.id };
    let body: Json;
    try {
      body = await gw.webpayCommit(p.tokenWs);
    } catch (e) {
      // Commit repetido (recarga del navegador) o caída: se consulta el estado.
      try {
        body = await gw.webpayStatus(p.tokenWs);
      } catch {
        if (e instanceof GatewayHttpError) return { status: "UNKNOWN", paymentId: pay.id };
        throw e;
      }
    }
    const v = webpayVerdict(body);
    const s = await settle(pay.id, v, p.tokenWs, body);
    return { status: s === "PAID" || s === "ALREADY_PAID" ? "PAID" : "FAILED", paymentId: pay.id };
  }
  const pay = p.tbkToken ? await lookup("WEBPAY_PLUS", null, p.tbkToken) : p.buyOrder ? await lookup("WEBPAY_PLUS", p.buyOrder, null) : null;
  if (!pay) return { status: "UNKNOWN" };
  if (pay.status === "PENDING") await settle(pay.id, { ok: false, amount: null, code: p.tbkToken ? "ABORTED" : "TIMEOUT" }, null, {});
  return { status: "FAILED", paymentId: pay.id };
}

/**
 * Retorno de Bci Pagos (returnUrl o cancelUrl). El resultado se lee con
 * RETRIEVE ORDER desde el servidor; los parámetros del navegador
 * (resultIndicator) no se usan para confirmar.
 */
export async function handleBciReturn(orderId: string, cancelled: boolean): Promise<{ status: "PAID" | "FAILED" | "PENDING" | "UNKNOWN"; paymentId?: string }> {
  const pay = await lookup("BCI_PAGOS", orderId, null);
  if (!pay) return { status: "UNKNOWN" };
  if (pay.status === "PAID") return { status: "PAID", paymentId: pay.id };
  const order = await paymentGateways().bciRetrieveOrder(orderId);
  if (!order) {
    if (cancelled && pay.status === "PENDING") await settle(pay.id, { ok: false, amount: null, code: "BCI_CANCELLED" }, orderId, {});
    return { status: cancelled ? "FAILED" : "UNKNOWN", paymentId: pay.id };
  }
  const v = bciVerdict(order);
  if (!v.ok && !cancelled && (order.status === "AUTHORIZED" || order.status === "INITIATED")) return { status: "PENDING", paymentId: pay.id };
  const s = await settle(pay.id, v, orderId, order);
  return { status: s === "PAID" || s === "ALREADY_PAID" ? "PAID" : "FAILED", paymentId: pay.id };
}

/**
 * Cargo Oneclick de una cuota (PAT). Antes de cobrar, si la cuota ya tiene
 * una orden de compra anterior, se consulta su estado en Transbank: así un
 * timeout nunca termina en doble cobro.
 */
export async function chargeOneclick(paymentId: string): Promise<string> {
  const gw = paymentGateways();
  const info = await withSystemContext(async (tx) => {
    const p = await tx.payment.findUnique({ where: { id: paymentId }, select: { status: true, amountClp: true, buyOrder: true, payerUserId: true, gateway: true } });
    if (!p?.payerUserId) return null;
    const [card] = await tx.$queryRaw<{ id: string; username: string; tbk_user_enc: Uint8Array }[]>`SELECT * FROM billing.card_for_charge(${p.payerUserId}::uuid)`;
    return { p, card };
  });
  if (!info) throw new PaymentError("NOT_FOUND");
  const { p, card } = info;
  if (p.status === "PAID") return "ALREADY_PAID";
  if (p.status !== "PENDING" && p.status !== "FAILED") return `SKIP_${p.status}`;
  const claimed = await withSystemContext(async (tx) => {
    const [r] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT billing.payment_claim(${paymentId}::uuid) AS ok`;
    return r?.ok ?? false;
  });
  if (!claimed) return "BUSY";

  if (p.buyOrder && p.gateway === "ONECLICK") {
    const prev = await gw.oneclickStatus(p.buyOrder).catch(() => null);
    if (prev && oneclickVerdict(prev).ok) return settle(paymentId, oneclickVerdict(prev), p.buyOrder, prev);
  }
  if (!card) return "NO_CARD";

  const tbkUser = (await fieldCipher().decrypt(card.tbk_user_enc, tbkUserAad(card.username))).toString("utf8");
  const buyOrder = newBuyOrder();
  await withSystemContext((tx) => tx.$executeRaw`SELECT billing.payment_begin(${paymentId}::uuid, 'ONECLICK'::billing."PaymentGateway", ${buyOrder}, ${buyOrder})`);
  let body: Json | null;
  try {
    body = await gw.oneclickAuthorize({ username: card.username, tbkUser, buyOrder, childBuyOrder: childBuyOrder(buyOrder), amount: p.amountClp });
  } catch {
    // Sin respuesta: se pregunta a Transbank. Si no hay certeza, la cuota
    // queda PENDIENTE con esta orden y el próximo ciclo vuelve a consultar.
    body = await gw.oneclickStatus(buyOrder).catch(() => null);
    if (!body) return "UNKNOWN";
  }
  return settle(paymentId, oneclickVerdict(body), buyOrder, body);
}

/** Proceso programado: cuotas PAT vencidas y reintentos d+1/d+3/d+7. */
export async function runPatCharges(limit = 200): Promise<{ charged: number; paid: number; failed: number; other: number }> {
  const due = await withSystemContext((tx) =>
    tx.$queryRaw<{ payment_id: string }[]>`SELECT payment_id FROM billing.payments_to_charge(${limit}::int)`,
  );
  const out = { charged: 0, paid: 0, failed: 0, other: 0 };
  for (const d of due) {
    out.charged++;
    try {
      const s = await chargeOneclick(d.payment_id);
      if (s === "PAID" || s === "ALREADY_PAID") out.paid++;
      else if (s === "FAILED") out.failed++;
      else out.other++;
    } catch (e) {
      out.other++;
      console.error("[pat-charge]", d.payment_id, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/**
 * Webhook Khipu (firma ya verificada). El aviso solo dispara la consulta: el
 * estado y el monto se leen de la API de Khipu con nuestra llave.
 */
export async function handleKhipuNotification(paymentIdAtKhipu: string, payload: Json): Promise<"PAID" | "FAILED" | "PENDING" | "DUPLICATE" | "ORPHAN"> {
  const isNew = await withSystemContext(async (tx) => {
    const [r] = await tx.$queryRaw<{ n: boolean }[]>`SELECT billing.webhook_record('KHIPU', ${paymentIdAtKhipu}, true, ${JSON.stringify(payload)}::jsonb) AS n`;
    return r?.n ?? false;
  });
  if (!isNew) return "DUPLICATE";
  const body = await paymentGateways().khipuGet(paymentIdAtKhipu);
  const v = khipuVerdict(body);
  const pay = await lookup("KHIPU", null, paymentIdAtKhipu);
  let out: "PAID" | "FAILED" | "PENDING" | "ORPHAN";
  if (!pay) {
    out = "ORPHAN";
    if (v.ok) {
      await withSystemContext((tx) =>
        tx.$executeRaw`INSERT INTO platform.ops_incidents (kind, detail) VALUES ('PAYMENT_ORPHAN', ${`Khipu ${paymentIdAtKhipu} pagado por ${v.amount ?? "?"} sin cuota asociada: devolver o imputar.`.slice(0, 300)})`,
      );
    }
  } else if (v.ok) {
    const s = await settle(pay.id, v, paymentIdAtKhipu, body);
    out = s === "PAID" || s === "ALREADY_PAID" ? "PAID" : "FAILED";
  } else if (body.status === "pending" || body.status === "verifying") {
    out = "PENDING";
  } else {
    await settle(pay.id, v, paymentIdAtKhipu, body);
    out = "FAILED";
  }
  await withSystemContext((tx) => tx.$executeRaw`SELECT billing.webhook_processed('KHIPU', ${paymentIdAtKhipu})`);
  return out;
}

/* -------------------------------------------------------------------------- */
/* Devoluciones (Finanzas)                                                     */
/* -------------------------------------------------------------------------- */

export const RefundInput = z.object({ amountClp: z.number().int().positive(), reason: z.string().trim().min(5).max(200) });

/**
 * Devuelve en la pasarela y después registra en la base (que deja las Notas
 * de Crédito en cola). Khipu no reversa transferencias: Finanzas devuelve por
 * transferencia y aquí solo se registra.
 */
export async function refundPayment(ctx: UserCtx, paymentId: string, raw: unknown): Promise<{ creditNotes: number; gatewayRefund: boolean }> {
  const i = RefundInput.parse(raw);
  const p = await withRlsContext(ctx, (tx) =>
    tx.payment.findUnique({ where: { id: paymentId }, select: { status: true, gateway: true, amountClp: true, refundedClp: true, gatewayTxId: true, buyOrder: true } }),
  );
  if (!p) throw new PaymentError("NOT_FOUND");
  if (p.status !== "PAID" || p.refundedClp + i.amountClp > p.amountClp) throw new PaymentError("REFUND_AMOUNT");
  const gw = paymentGateways();
  let gatewayRefund = false;
  try {
    if (p.gateway === "WEBPAY_PLUS" && p.gatewayTxId) {
      await gw.webpayRefund(p.gatewayTxId, i.amountClp);
      gatewayRefund = true;
    } else if (p.gateway === "BCI_PAGOS" && p.buyOrder) {
      const order = await gw.bciRetrieveOrder(p.buyOrder);
      const txs = Array.isArray(order?.transaction) ? (order.transaction as { transaction?: { id?: unknown; type?: unknown } }[]) : [];
      const payTx = txs.find((t) => t.transaction?.type === "PAYMENT" || t.transaction?.type === "CAPTURE")?.transaction?.id;
      // El id de la devolución debe ser nuevo: se deriva del monto ya devuelto.
      if (typeof payTx !== "string") throw new Error("Bci Pagos sin transacción de pago");
      await gw.bciRefund({ orderId: p.buyOrder, amount: i.amountClp, transactionId: `refund-${p.refundedClp + i.amountClp}` });
      gatewayRefund = true;
    } else if (p.gateway === "ONECLICK" && p.buyOrder) {
      await gw.oneclickRefund({ buyOrder: p.buyOrder, childBuyOrder: childBuyOrder(p.buyOrder), amount: i.amountClp });
      gatewayRefund = true;
    }
  } catch {
    throw new PaymentError("GATEWAY_ERROR");
  }
  try {
    const n = await withRlsContext(ctx, async (tx) => {
      const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT billing.payment_refund(${paymentId}::uuid, ${i.amountClp}::int, ${i.reason}) AS n`;
      return r?.n ?? 0;
    });
    return { creditNotes: n, gatewayRefund };
  } catch (e) {
    if (gatewayRefund) {
      // El dinero ya salió: queda incidencia para registrarlo a mano.
      await withSystemContext((tx) =>
        tx.$executeRaw`INSERT INTO platform.ops_incidents (kind, ref_id, detail) VALUES ('REFUND_FAILED', ${paymentId}::uuid, ${`Devolución de ${i.amountClp} hecha en la pasarela sin registro en la base.`})`,
      ).catch(() => undefined);
    }
    mapDbError(e);
  }
}

/* -------------------------------------------------------------------------- */
/* Lecturas del portal                                                         */
/* -------------------------------------------------------------------------- */

export interface MyPayment {
  id: string;
  carePlanId: string;
  planCode: string;
  installmentNo: number;
  amountClp: number;
  dueOn: string | null;
  status: string;
  gateway: string;
  paidAt: Date | null;
  refundedClp: number;
}

export async function myPayments(ctx: UserCtx, patientId: string): Promise<MyPayment[]> {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ id: string; care_plan_id: string; plan_code: string; installment_no: number; amount_clp: number; due_on: Date | null; status: string; gateway: string; paid_at: Date | null; refunded_clp: number }[]>`
      SELECT * FROM billing.my_payments(${patientId}::uuid)`,
  );
  return rows.map((r) => ({
    id: r.id,
    carePlanId: r.care_plan_id,
    planCode: r.plan_code,
    installmentNo: r.installment_no,
    amountClp: r.amount_clp,
    dueOn: r.due_on ? r.due_on.toISOString().slice(0, 10) : null,
    status: r.status,
    gateway: r.gateway,
    paidAt: r.paid_at,
    refundedClp: r.refunded_clp,
  }));
}

export async function myCard(ctx: UserCtx): Promise<{ id: string; cardType: string | null; last4: string | null } | null> {
  const c = await withRlsContext(ctx, (tx) =>
    tx.cardInscription.findFirst({ where: { userId: ctx.userId, status: "ACTIVE" }, select: { id: true, cardType: true, cardLast4: true } }),
  );
  return c ? { id: c.id, cardType: c.cardType, last4: c.cardLast4 } : null;
}
