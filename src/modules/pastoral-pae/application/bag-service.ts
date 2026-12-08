/**
 * Bolsas anónimas · casos de uso.
 *  - Administración: crea bolsas y emite códigos (se muestran una sola vez).
 *  - Finanzas: resumen y glosa de factura ciega.
 *  - Cliente: solo totales de sus bolsas.
 *  - Paciente: canjea un código y queda con un plan financiado por la bolsa.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { CreateBagInput, IssueCodesInput, RedeemInput, type BagKind } from "../domain/bags";

export type BagCtx = RlsContext & { userId: string };

export class BagError extends Error {
  constructor(readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID", message?: string) {
    super(message ?? code);
  }
}

function mapDbError(e: unknown): never {
  const m = e instanceof Error ? e.message : String(e);
  if (/BAG_CODE_INVALID/.test(m)) throw new BagError("INVALID", "El código no es válido o ya fue usado.");
  if (/BAG_EXPIRED/.test(m)) throw new BagError("CONFLICT", "La bolsa de este código no está vigente.");
  if (/BAG_ALREADY_ACTIVE/.test(m)) throw new BagError("CONFLICT", "Ya tienes un plan activo con esta bolsa.");
  if (/BAG_AUDIENCE_INVALID/.test(m)) throw new BagError("INVALID", "Ese destinatario no corresponde al tipo de bolsa.");
  if (/BAG_COMPOSITION/.test(m)) throw new BagError("INVALID", "La composición de la bolsa no es válida.");
  if (/BAG_NOT_FOUND/.test(m)) throw new BagError("NOT_FOUND");
  if (/FORBIDDEN|ADMIN_ONLY|42501|permission denied|row-level security/.test(m)) throw new BagError("FORBIDDEN");
  throw e;
}

export interface BagSummary {
  publicNumber: number; kind: BagKind; clientId: string; validFrom: string; validUntil: string;
  creditsTotal: number; creditsUsed: number; creditsLeft: number; codesIssued: number | null; codesRedeemed: number | null;
}
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export async function bagSummary(ctx: BagCtx, clientId: string | null): Promise<BagSummary[]> {
  const c = clientId ? z.uuid().parse(clientId) : null;
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ public_number: number; kind: BagKind; client_ref: string; valid_from: Date; valid_until: Date; credits_total: number;
      credits_used: number; credits_left: number; codes_issued: number | null; codes_redeemed: number | null }[]>`
      SELECT * FROM org_anonymous.bag_summary(${c}::uuid)`;
    return rows.map((r) => ({
      publicNumber: r.public_number, kind: r.kind, clientId: r.client_ref, validFrom: dayKey(r.valid_from), validUntil: dayKey(r.valid_until),
      creditsTotal: r.credits_total, creditsUsed: r.credits_used, creditsLeft: r.credits_left, codesIssued: r.codes_issued, codesRedeemed: r.codes_redeemed,
    }));
  }).catch(mapDbError);
}

export async function bagDetail(ctx: BagCtx, publicNumber: number) {
  const n = z.number().int().positive().parse(publicNumber);
  return withRlsContext(ctx, async (tx) => {
    // RLS bag_staff: solo administración y Finanzas.
    const b = await tx.paeBag.findUnique({ where: { publicNumber: n }, select: { publicNumber: true, kind: true, clientRef: true, composition: true, validFrom: true, validUntil: true, creditsTotal: true } });
    if (!b) throw new BagError("NOT_FOUND");
    const left = await tx.$queryRaw<{ kind: string; used: number }[]>`
      SELECT c.service_kind AS kind, count(*)::int AS used FROM org_anonymous.pae_consumptions c
      JOIN org_anonymous.pae_bags b ON b.id = c.bag_id WHERE b.public_number = ${n} GROUP BY c.service_kind`.catch(() => []);
    const org = await tx.organization.findUnique({ where: { id: b.clientRef }, select: { name: true } });
    return {
      publicNumber: b.publicNumber, kind: b.kind as BagKind, clientName: org?.name ?? "—", composition: b.composition as Record<string, number>,
      validFrom: dayKey(b.validFrom), validUntil: dayKey(b.validUntil), creditsTotal: b.creditsTotal,
      usedByKind: Object.fromEntries(left.map((r) => [r.kind, r.used])) as Record<string, number>,
    };
  }).catch(mapDbError);
}

export async function createBag(ctx: BagCtx, input: unknown) {
  const v = CreateBagInput.parse(input);
  const total = Object.values(v.composition).reduce((a, b) => a + (b ?? 0), 0);
  return withRlsContext(ctx, async (tx) => {
    const b = await tx.paeBag.create({
      data: { clientRef: v.clientId, kind: v.kind, composition: v.composition, creditsTotal: total, validFrom: new Date(v.validFrom), validUntil: new Date(v.validUntil) },
      select: { publicNumber: true, creditsTotal: true },
    });
    return b;
  }).catch(mapDbError);
}

/** Emite códigos. Se devuelven en claro solo en esta respuesta. */
export async function issueCodes(ctx: BagCtx, publicNumber: number, input: unknown): Promise<string[]> {
  const n = z.number().int().positive().parse(publicNumber);
  const v = IssueCodesInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ c: string }[]>`
      SELECT c FROM org_anonymous.issue_bag_codes(${n}::int, ${v.audience}::org_anonymous."IdokRespondentType", ${v.n}::int) AS c`;
    return rows.map((r) => r.c);
  }).catch(mapDbError);
}

export const InvoiceInput = z.object({ from: z.iso.date(), to: z.iso.date() }).refine((v) => v.to >= v.from, { path: ["to"], message: "Rango inválido." });

export async function blindInvoiceLine(ctx: BagCtx, publicNumber: number, input: unknown) {
  const n = z.number().int().positive().parse(publicNumber);
  const v = InvoiceInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ description: string; credits: number }[]>`
      SELECT * FROM org_anonymous.pae_blind_invoice_line(${n}::int, ${v.from}::date, ${v.to}::date)`;
    if (!r) throw new BagError("NOT_FOUND");
    return r;
  }).catch(mapDbError);
}

/** El paciente o su representante canjea un código; devuelve el plan creado. */
export async function redeemCode(ctx: BagCtx, input: unknown): Promise<{ planId: string }> {
  const v = RedeemInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT clinical_core.redeem_bag_code(${v.patientId}::uuid, ${v.code}) AS id`;
    return { planId: r!.id };
  }).catch(mapDbError);
}
