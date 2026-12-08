/**
 * Reglas puras de pagos: qué pasarela admite cada plan, órdenes de compra,
 * firma de Khipu y lectura de las respuestas de Transbank.
 *
 * Pasarelas por tipo de plan (ARQUITECTURA §11):
 *   - Pago único (D0, D1, D2, S5): Webpay Plus, Bci Pagos o Khipu.
 *   - Planes en 2 o 3 cuotas (Fonasa, S1–S4, S6): Oneclick (PAT, cobro
 *     automático con reintentos d+1, d+3 y d+7) o Khipu cuota a cuota.
 *   - Una cuota suelta (atrasada o rechazada) se puede pagar a mano con
 *     Webpay Plus, Bci Pagos o Khipu.
 *   - Transferencia bancaria: solo clientes B2B (factura), nunca checkout B2C.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { payments as payCfg, plans, type PlanCode } from "@/config/koinonos.config";

export type CheckoutGateway = "WEBPAY_PLUS" | "ONECLICK" | "KHIPU" | "BCI_PAGOS";

export class PaymentError extends Error {
  constructor(
    readonly code:
      | "GATEWAY_NOT_ALLOWED"
      | "GATEWAY_DISABLED"
      | "PLAN_BLOCKED"
      | "PLAN_ACTIVE"
      | "NOT_PAYABLE"
      | "NOT_FOUND"
      | "GATEWAY_ERROR"
      | "NO_CARD"
      | "REFUND_AMOUNT",
    message?: string,
  ) {
    super(message ?? code);
  }
}

export function isSinglePaymentPlan(plan: PlanCode): boolean {
  return (payCfg.singlePaymentPlans as readonly string[]).includes(plan) || plans[plan].installments === 1;
}

/** Pasarelas que se ofrecen en el checkout de un plan. */
export function gatewaysForPlan(plan: PlanCode): CheckoutGateway[] {
  return isSinglePaymentPlan(plan) ? ["WEBPAY_PLUS", "BCI_PAGOS", "KHIPU"] : ["ONECLICK", "KHIPU"];
}

/** Pasarelas para pagar a mano una cuota pendiente o rechazada. */
export function gatewaysForInstallment(planInstallments: number): CheckoutGateway[] {
  const manual: CheckoutGateway[] = ["WEBPAY_PLUS", "BCI_PAGOS", "KHIPU"];
  return planInstallments > 1 ? [...manual, "ONECLICK"] : manual;
}

export const gatewayLabel: Record<CheckoutGateway | "BANK_TRANSFER", string> = {
  WEBPAY_PLUS: "Webpay (débito, crédito o prepago)",
  ONECLICK: "Tarjeta inscrita (cobro automático de cuotas)",
  KHIPU: "Transferencia simplificada (Khipu)",
  BCI_PAGOS: "Tarjeta de crédito o débito (Bci Pagos)",
  BANK_TRANSFER: "Transferencia bancaria",
};

/**
 * Orden de compra para Transbank y Khipu: hasta 26 caracteres de
 * [A-Za-z0-9_-]. Formato "K" + tiempo en base 36 + 10 caracteres aleatorios
 * (≈ 20 caracteres): única aunque se reintente el mismo pago.
 */
export function newBuyOrder(now = Date.now()): string {
  const rnd = randomBytes(8).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 10).padEnd(10, "0");
  return `K${now.toString(36)}${rnd}`;
}

/** Orden de compra de la tienda hija (Oneclick Mall): distinta de la del mall. */
export function childBuyOrder(parent: string): string {
  return `${parent.slice(0, 24)}C1`;
}

export const BUY_ORDER_RE = /^[A-Za-z0-9_-]{1,26}$/;

/** Usuario Oneclick derivado del id de la plataforma (no expone RUT ni correo). */
export function oneclickUsername(userId: string): string {
  return `k-${userId.toLowerCase()}`;
}

/** Contexto de cifrado (AAD) del tbk_user: liga el valor a su usuario Oneclick. */
export function tbkUserAad(username: string): string {
  return `card_inscriptions.tbk_user_enc:${username}`;
}

/** "XXXXXXXXXXXX6623" → "6623". */
export function cardLast4(cardNumber: unknown): string | null {
  if (typeof cardNumber !== "string") return null;
  const m = /(\d{4})$/.exec(cardNumber.trim());
  return m ? m[1]! : null;
}

/* -------------------------------------------------------------------------- */
/* Firma de webhooks Khipu (API v3)                                            */
/* -------------------------------------------------------------------------- */

/**
 * Cabecera `x-khipu-signature: t=<ms o s>,s=<base64>` con
 * s = HMAC-SHA256(secreto, "<t>.<cuerpo crudo>").
 * Se verifica sobre el cuerpo crudo y con ventana anti-replay.
 */
export function verifyKhipuSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  opts: { now?: number; toleranceSeconds?: number } = {},
): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  ) as Record<string, string | undefined>;
  const t = parts.t;
  const s = parts.s;
  if (!t || !s || !/^\d{10,13}$/.test(t)) return false;
  const tsSeconds = t.length === 13 ? Number(t) / 1000 : Number(t);
  const now = (opts.now ?? Date.now()) / 1000;
  if (Math.abs(now - tsSeconds) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  let given: Buffer;
  try {
    given = Buffer.from(s, "base64");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Solo pruebas y simulador: arma la cabecera que enviaría Khipu. */
export function signKhipu(rawBody: string, secret: string, t = String(Date.now())): string {
  return `t=${t},s=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("base64")}`;
}

/* -------------------------------------------------------------------------- */
/* Lectura de respuestas                                                       */
/* -------------------------------------------------------------------------- */

export interface GatewayVerdict {
  ok: boolean;
  amount: number | null;
  code: string;
}

/** Webpay Plus (commit o status): aprobado solo con AUTHORIZED y response_code 0. */
export function webpayVerdict(body: { status?: unknown; response_code?: unknown; amount?: unknown }): GatewayVerdict {
  const ok = body.status === "AUTHORIZED" && body.response_code === 0;
  return { ok, amount: typeof body.amount === "number" ? body.amount : null, code: ok ? "OK" : `TBK_${String(body.response_code ?? body.status ?? "?")}` };
}

/** Oneclick Mall: se mira el detalle de la tienda hija. */
export function oneclickVerdict(body: { details?: unknown }): GatewayVerdict {
  const d = Array.isArray(body.details) ? (body.details[0] as { status?: unknown; response_code?: unknown; amount?: unknown } | undefined) : undefined;
  if (!d) return { ok: false, amount: null, code: "TBK_NO_DETAIL" };
  return webpayVerdict(d);
}

/**
 * Bci Pagos (Mastercard Gateway, RETRIEVE ORDER): pagado solo con
 * result SUCCESS, status CAPTURED y monto capturado completo.
 */
export function bciVerdict(body: { result?: unknown; status?: unknown; totalCapturedAmount?: unknown; amount?: unknown }): GatewayVerdict {
  const captured = Number(body.totalCapturedAmount ?? body.amount);
  const ok = body.result === "SUCCESS" && body.status === "CAPTURED";
  return { ok, amount: Number.isFinite(captured) ? Math.round(captured) : null, code: ok ? "OK" : `BCI_${String(body.status ?? body.result ?? "?")}` };
}

/** Khipu v3: "done" = pagado y conciliado. */
export function khipuVerdict(body: { status?: unknown; amount?: unknown }): GatewayVerdict {
  const amount = typeof body.amount === "number" ? body.amount : typeof body.amount === "string" ? Number(body.amount) : null;
  const ok = body.status === "done";
  return { ok, amount: amount !== null && Number.isFinite(amount) ? Math.round(amount) : null, code: ok ? "OK" : `KHIPU_${String(body.status ?? "?")}` };
}

/** Códigos que conviene explicar al paciente (resto: "rechazado por el banco"). */
export function failureMessage(code: string | null): string {
  if (!code) return "El pago no se completó.";
  if (code === "ABORTED") return "Anulaste el pago en Webpay.";
  if (code === "TIMEOUT") return "El formulario de pago expiró.";
  if (code.startsWith("KHIPU_")) return "Khipu no confirmó la transferencia.";
  if (code === "BCI_CANCELLED") return "Cancelaste el pago en Bci Pagos.";
  return "El banco rechazó el pago. Revisa el cupo o usa otro medio.";
}
