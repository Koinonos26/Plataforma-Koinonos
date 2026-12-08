/**
 * Emisión de DTE y obligaciones del F29.
 *
 * Despacho (proceso dte-dispatch, cada 5 min, contexto SYSTEM):
 *   1. billing.dte_due: en cola o en contingencia con reintento vencido. Las
 *      notas de crédito esperan a que su documento de referencia tenga folio.
 *   2. billing.dte_assign_folio: siguiente folio del CAF vigente (con candado).
 *      Sin folios → incidencia CAF_EXHAUSTED y el documento sigue en cola.
 *   3. XML + TED firmado con la llave del CAF; se guarda el XML timbrado.
 *   4. Envío al proveedor. Caída (red, 5xx) → CONTINGENCY con espera creciente
 *      (5 min × 2^intentos, tope 6 h; incidencia al octavo intento). Un
 *      documento en contingencia ya tiene folio y XML: se reenvía el mismo.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { withSystemContext } from "@/lib/db/jobs";
import { flag } from "@/lib/flags";
import { fieldCipher } from "@/lib/security/crypto";
import { isValidRut } from "@/lib/security/rut";
import { dte as dteCfg, tax } from "@/config/koinonos.config";
import { buildDteXml, chileDate, DteError, issuerFromEnv, parseCaf, type DteType } from "../domain/dte";
import { dteProvider, DteProviderUnavailable } from "../infrastructure/provider";

export type FinanceCtx = RlsContext & { userId: string };
type Issuer = "SPA" | "FOUNDATION";

export class BillingError extends Error {
  constructor(readonly code: "INVALID" | "CONFLICT" | "NOT_FOUND", message?: string) {
    super(message ?? code);
  }
}

const cafAad = (issuer: Issuer, type: number) => `caf_folio_ranges.caf_xml_enc:${issuer}:${type}`;

function mapDb(e: unknown): never {
  const msg = e instanceof Error ? e.message : "";
  if (/CAF_OVERLAP/.test(msg)) throw new BillingError("CONFLICT", "Ese rango de folios ya está cargado.");
  if (/CAF_TYPE_NOT_ALLOWED/.test(msg)) throw new BillingError("INVALID", "Ese emisor no emite ese tipo de documento.");
  if (/INVOICE_BAG_NOT_FOUND/.test(msg)) throw new BillingError("NOT_FOUND", "No existe esa bolsa institucional.");
  if (/INVOICE_/.test(msg)) throw new BillingError("INVALID", "Revisa RUT, monto y glosa de la factura.");
  throw e;
}

/* -------------------------------------------------------------------------- */
/* CAF                                                                         */
/* -------------------------------------------------------------------------- */

/** Finanzas sube el XML del CAF descargado del SII; se valida y se guarda cifrado. */
export async function registerCaf(ctx: FinanceCtx, issuer: Issuer, xml: string): Promise<{ id: string; dteType: number; from: number; to: number }> {
  let caf;
  try {
    caf = parseCaf(xml);
  } catch (e) {
    throw new BillingError("INVALID", e instanceof Error ? e.message : "CAF inválido.");
  }
  const expectedRut = (process.env[issuer === "SPA" ? "SII_SPA_RUT" : "SII_FOUNDATION_RUT"] ?? "").replace(/\./g, "").toUpperCase();
  if (expectedRut && caf.issuerRut !== expectedRut) throw new BillingError("INVALID", `El CAF es del RUT ${caf.issuerRut}, no del emisor ${issuer}.`);
  const enc = await fieldCipher().encrypt(xml, cafAad(issuer, caf.dteType));
  const authorized = /^\d{4}-\d{2}-\d{2}$/.test(caf.authorizedOn) ? new Date(`${caf.authorizedOn}T12:00:00Z`) : new Date();
  const id = await withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT billing.caf_register(${issuer}::billing."DteIssuer", ${caf.dteType}::int, ${caf.from}::int, ${caf.to}::int, ${enc}, ${authorized}) AS id`;
    return r!.id;
  }).catch(mapDb);
  return { id, dteType: caf.dteType, from: caf.from, to: caf.to };
}

/* -------------------------------------------------------------------------- */
/* Facturas B2B (incluida la factura ciega pastoral)                           */
/* -------------------------------------------------------------------------- */

export const B2bInvoiceInput = z
  .object({
    issuer: z.enum(["SPA", "FOUNDATION"]),
    receiverRut: z.string().trim().transform((v) => v.replace(/\./g, "").toUpperCase()).refine(isValidRut, "RUT inválido."),
    receiverName: z.string().trim().min(3).max(100),
    amountClp: z.number().int().positive().max(500_000_000),
    description: z.string().trim().max(200).optional(),
    bagPublicNumber: z.number().int().positive().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  })
  .refine((v) => v.bagPublicNumber === undefined || (v.from && v.to && v.to >= v.from), { path: ["to"], message: "La factura ciega necesita el período." })
  .refine((v) => v.bagPublicNumber !== undefined || (v.description && v.description.length >= 5), { path: ["description"], message: "Escribe la glosa." });

export async function queueB2bInvoice(ctx: FinanceCtx, raw: unknown): Promise<string> {
  const v = B2bInvoiceInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT billing.queue_b2b_invoice(${v.issuer}::billing."DteIssuer", ${v.receiverRut}, ${v.receiverName}, ${v.amountClp}::int,
        ${v.description ?? null}, ${v.bagPublicNumber ?? null}::int, ${v.from ?? null}::date, ${v.to ?? null}::date, ${v.idempotencyKey}) AS id`;
    return r!.id;
  }).catch(mapDb);
}

/* -------------------------------------------------------------------------- */
/* Despacho                                                                    */
/* -------------------------------------------------------------------------- */

interface EmissionRow {
  id: string; issuer: Issuer; dte_type: number; folio: number; net_clp: number; exempt_clp: number; iva_clp: number; total_clp: number;
  description: string; receiver_rut: string | null; receiver_name: string | null; created_at: Date; ref_type: number | null; ref_folio: number | null;
  ref_date: Date | null; is_blind: boolean;
}

export async function dispatchOne(dteId: string, now = new Date()): Promise<"SENT" | "ACCEPTED" | "ACCEPTED_WITH_REPAIRS" | "REJECTED" | "CONTINGENCY" | "NO_FOLIO"> {
  const prep = await withSystemContext(async (tx) => {
    const [f] = await tx.$queryRaw<{ folio: number; caf_range_id: string; caf_xml_enc: Uint8Array }[]>`SELECT * FROM billing.dte_assign_folio(${dteId}::uuid)`;
    if (!f) return null;
    const [d] = await tx.$queryRaw<EmissionRow[]>`SELECT * FROM billing.dte_for_emission(${dteId}::uuid)`;
    const stored = await tx.$queryRaw<{ xml: Uint8Array }[]>`SELECT xml FROM billing.dte_xml_store WHERE dte_id = ${dteId}::uuid`;
    let refTotal: number | null = null;
    if (d?.ref_folio !== null && d?.ref_folio !== undefined) {
      const [r] = await tx.$queryRaw<{ t: number }[]>`
        SELECT r.total_clp AS t FROM billing.dte_documents d JOIN billing.dte_documents r ON r.id = d.references_dte_id WHERE d.id = ${dteId}::uuid`;
      refTotal = r?.t ?? null;
    }
    return { f, d: d!, storedXml: stored[0]?.xml ?? null, refTotal };
  });
  if (!prep) return "NO_FOLIO";
  const { d, f } = prep;
  const type = d.dte_type as DteType;

  let xml: string;
  if (prep.storedXml) {
    // Contingencia: se reenvía exactamente el mismo documento timbrado.
    xml = Buffer.from(prep.storedXml).toString("latin1");
  } else {
    const issuer = issuerFromEnv(d.issuer, process.env, dteCfg.issuers[d.issuer].legalName);
    const caf = parseCaf((await fieldCipher().decrypt(f.caf_xml_enc, cafAad(d.issuer, type))).toString("utf8"));
    xml = buildDteXml(
      {
        id: d.id,
        type,
        folio: f.folio,
        issuedOn: chileDate(now),
        amounts: { net: d.net_clp, exempt: d.exempt_clp, iva: d.iva_clp, total: d.total_clp },
        description: d.description,
        receiverRut: d.receiver_rut,
        receiverName: d.receiver_name,
        reference:
          type === 61 && d.ref_type !== null && d.ref_folio !== null
            ? {
                type: d.ref_type,
                folio: d.ref_folio,
                date: d.ref_date ? d.ref_date.toISOString().slice(0, 10) : chileDate(now),
                reason: d.description.replace(/^Nota de crédito:\s*/, "").slice(0, 90) || "Devolución",
                code: prep.refTotal !== null && d.total_clp >= prep.refTotal ? 1 : 3,
              }
            : null,
      },
      issuer,
      caf,
      now,
    );
    await withSystemContext((tx) => tx.$executeRaw`SELECT billing.dte_store_xml(${dteId}::uuid, ${Buffer.from(xml, "latin1")})`);
  }

  const issuerRut = issuerFromEnv(d.issuer, process.env, dteCfg.issuers[d.issuer].legalName).rut;
  const xmlKey = await withSystemContext(async (tx) => {
    const [r] = await tx.$queryRaw<{ k: string }[]>`SELECT 'db:' || sha256 AS k FROM billing.dte_xml_store WHERE dte_id = ${dteId}::uuid`;
    return r?.k ?? null;
  });
  try {
    const r = await dteProvider().send({ issuerRut, dteType: type, folio: f.folio, xml });
    await withSystemContext((tx) => tx.$executeRaw`SELECT billing.dte_mark(${dteId}::uuid, ${r.status}::billing."DteStatus", ${r.trackId}, ${xmlKey}, ${r.detail ?? null})`);
    return r.status;
  } catch (e) {
    if (!(e instanceof DteProviderUnavailable)) throw e;
    await withSystemContext((tx) => tx.$executeRaw`SELECT billing.dte_mark(${dteId}::uuid, 'CONTINGENCY'::billing."DteStatus", NULL, ${xmlKey}, ${e.message})`);
    return "CONTINGENCY";
  }
}

export async function runDteDispatch(limit = 100): Promise<Record<string, number>> {
  if (!(await flag("billing.sii_dte"))) return { disabled: 1 };
  const ids = await withSystemContext((tx) => tx.$queryRaw<{ id: string }[]>`SELECT id FROM billing.dte_due(${limit}::int) AS id`);
  const out: Record<string, number> = {};
  for (const { id } of ids) {
    let r: string;
    try {
      r = await dispatchOne(id);
    } catch (e) {
      // Datos del emisor o del CAF incompletos: el documento queda en cola.
      r = e instanceof DteError ? `ERROR_${e.code}` : "ERROR";
      console.error("[dte-dispatch]", id, e instanceof Error ? e.message : e);
    }
    out[r] = (out[r] ?? 0) + 1;
  }
  return out;
}

/** Alerta de folios: tipos con menos del 15 % autorizado disponible. */
export async function runCafAlert(): Promise<{ low: number }> {
  return withSystemContext(async (tx) => {
    const low = await tx.$queryRaw<{ issuer: string; dte_type: number; remaining: bigint; remaining_pct: number }[]>`
      SELECT * FROM billing.caf_low_stock(${dteCfg.cafLowStockAlertPct}::numeric)`;
    for (const l of low) {
      const detail = `Quedan ${l.remaining} folios (${Number(l.remaining_pct).toFixed(1)} %) de ${l.issuer} tipo ${l.dte_type}: pide un CAF nuevo al SII.`;
      await tx.$executeRaw`
        INSERT INTO platform.ops_incidents (kind, detail)
        SELECT 'CAF_LOW_STOCK', ${detail}
         WHERE NOT EXISTS (SELECT 1 FROM platform.ops_incidents i WHERE i.kind = 'CAF_LOW_STOCK' AND i.resolved_at IS NULL
                             AND i.detail LIKE ${`%de ${l.issuer} tipo ${l.dte_type}:%`})`;
    }
    return { low: low.length };
  });
}

/* -------------------------------------------------------------------------- */
/* F29                                                                         */
/* -------------------------------------------------------------------------- */

/** Mes anterior en hora de Chile ("2026-11-01"). */
export function previousPeriod(now = new Date()): string {
  const [y, m] = chileDate(now).split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
}

/** Borrador F29 del mes anterior para ambos emisores (se recalcula hasta el día 20). */
export async function runF29Drafts(now = new Date()): Promise<{ period: string; issuers: number }> {
  const period = previousPeriod(now);
  await withSystemContext(async (tx) => {
    for (const issuer of ["SPA", "FOUNDATION"] as const) {
      await tx.$queryRaw`SELECT billing.f29_compute(${issuer}::billing."DteIssuer", ${period}::date, ${tax.ppmPct}::numeric)`;
    }
  });
  return { period, issuers: 2 };
}

export async function computeF29(ctx: FinanceCtx, issuer: Issuer, period: string): Promise<void> {
  const p = z.string().regex(/^\d{4}-\d{2}-01$/).parse(period);
  await withRlsContext(ctx, (tx) => tx.$queryRaw`SELECT billing.f29_compute(${issuer}::billing."DteIssuer", ${p}::date, ${tax.ppmPct}::numeric)`);
}

export const PurchaseInput = z.object({
  issuer: z.enum(["SPA", "FOUNDATION"]),
  period: z.string().regex(/^\d{4}-\d{2}-01$/),
  supplierRut: z.string().trim().transform((v) => v.replace(/\./g, "").toUpperCase()).refine(isValidRut, "RUT inválido."),
  docType: z.union([z.literal(33), z.literal(34), z.literal(46), z.literal(56), z.literal(61)]),
  folio: z.number().int().positive(),
  netClp: z.number().int().min(0),
  exemptClp: z.number().int().min(0),
  ivaClp: z.number().int().min(0),
  usage: z.enum(["AFECTO", "COMUN", "EXENTO"]),
});

/** Documento de compra para el crédito fiscal (AFECTO íntegro, COMUN proporcional, EXENTO sin crédito). */
export async function addPurchase(ctx: FinanceCtx, raw: unknown): Promise<void> {
  const v = PurchaseInput.parse(raw);
  await withRlsContext(ctx, (tx) =>
    tx.purchaseInvoice.create({
      data: {
        issuer: v.issuer, period: new Date(`${v.period}T00:00:00Z`), supplierRut: v.supplierRut, docType: v.docType, folio: BigInt(v.folio),
        netClp: v.netClp, exemptClp: v.exemptClp, ivaClp: v.ivaClp, usage: v.usage, createdBy: ctx.userId,
      },
      select: { id: true },
    }),
  ).catch((e: unknown) => {
    if (e instanceof Error && /Unique constraint|P2002/.test(e.message)) throw new BillingError("CONFLICT", "Ese documento de compra ya está registrado.");
    throw e;
  });
}
