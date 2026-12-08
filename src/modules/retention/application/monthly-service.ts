/**
 * Liquidación mensual: lo que ve y hace cada profesional (billetera) y lo que
 * gestiona Finanzas (revisión de boletas y nóminas de pago).
 *
 * Toda transición pasa por funciones de la base (RLS + máquina de estados):
 * la aplicación solo lee el documento subido, cifra la cuenta bancaria y arma
 * la nómina en CSV.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher, lookupHash, sha256Hex } from "@/lib/security/crypto";
import { defaultScanner } from "@/lib/security/file-scan";
import { normalizeRut } from "@/lib/security/rut";
import { practitionerFor } from "@/modules/clinical/application/chart-service";
import {
  bciPayrollRows, extractInvoice, InvoiceDeclaration, koinonosRut, monthLabel, payoutCsv, PayoutAccountInput, type MonthlyStatus, type PayoutRow,
} from "../domain/monthly";
import { buildXlsx } from "@/shared/lib/xlsx";

export type MonthlyCtx = RlsContext & { userId: string };

export class SettlementError extends Error {
  constructor(readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID", message?: string) {
    super(message ?? code);
  }
}

const messages: [RegExp, SettlementError["code"], string][] = [
  [/INVOICE_AMOUNT_MISMATCH/, "INVALID", "El monto bruto del documento debe ser exactamente el de la liquidación."],
  [/INVOICE_RECEIVER_MISMATCH/, "INVALID", `El documento debe estar emitido a Koinonos SpA, RUT ${koinonosRut}.`],
  [/INVOICE_KIND_MISMATCH/, "INVALID", "El tipo de documento no corresponde a tu régimen: BHE si emites boleta de honorarios; factura exenta si facturas como Sociedad de Profesionales."],
  [/INVOICE_ISSUER_MISMATCH/, "INVALID", "El RUT emisor no corresponde al tuyo (o al de tu sociedad registrada)."],
  [/INVOICE_NOT_EXPECTED/, "CONFLICT", "Esta liquidación no está esperando un documento."],
  [/settlement_invoice_folio_uq/, "CONFLICT", "Ese folio ya fue presentado."],
  [/SETTLEMENT_FORBIDDEN|FINANCE_ONLY/, "FORBIDDEN", "No tienes acceso a esta liquidación."],
  [/SETTLEMENT_PAID/, "CONFLICT", "La liquidación ya fue pagada."],
  [/INVOICE_REJECT_REASON/, "INVALID", "Indica el motivo del rechazo (al menos 5 caracteres)."],
  [/INVOICE_NOT_FOUND/, "NOT_FOUND", "Documento no encontrado."],
];
function mapDbError(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [re, code, text] of messages) if (re.test(msg)) throw new SettlementError(code, text);
  throw e;
}

const uuid = z.uuid();
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const num = (v: bigint | number | { toString(): string }) => Number(v);

interface CalendarRow { close_at: Date; notice_at: Date; window1_end: Date; window2_end: Date; batch1_on: Date; batch2_on: Date }

function mapSettlement(m: {
  id: string; settlementNo: bigint; period: Date; status: string; sessionsCompleted: number; sessionsNoShow: number; groupInstallments: number;
  totalAtencionesClp: bigint; tierPct: unknown; descuentoPlataformaClp: bigint; montoBrutoBoletaClp: bigint; taxRegime: string; retentionPct: unknown;
  retencionSiiClp: bigint; liquidoAPagarClp: bigint; glosa: string | null; closedAt: Date | null; noticeSentAt: Date | null; invoiceId: string | null;
  payoutBatchId: string | null; meritLevel: string;
}) {
  const period = day(m.period)!;
  return {
    id: m.id, settlementNo: num(m.settlementNo), period, periodLabel: monthLabel(period), status: m.status as MonthlyStatus,
    sessionsCompleted: m.sessionsCompleted, sessionsNoShow: m.sessionsNoShow, groupInstallments: m.groupInstallments,
    totalAtencionesClp: num(m.totalAtencionesClp), tierPct: num(m.tierPct as number), meritLevel: m.meritLevel,
    descuentoPlataformaClp: num(m.descuentoPlataformaClp), montoBrutoBoletaClp: num(m.montoBrutoBoletaClp), taxRegime: m.taxRegime,
    retentionPct: num(m.retentionPct as number), retencionSiiClp: num(m.retencionSiiClp), liquidoAPagarClp: num(m.liquidoAPagarClp),
    glosa: m.glosa, closedAt: m.closedAt, noticeSentAt: m.noticeSentAt, invoiceId: m.invoiceId, payoutBatchId: m.payoutBatchId,
  };
}

/* ======================================================= profesional */

export async function mySettlements(ctx: MonthlyCtx) {
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const rows = await tx.monthlySettlement.findMany({ where: { practitionerId: me.id }, orderBy: { period: "desc" }, take: 24 });
    const account = await tx.specialistPayoutAccount.findUnique({
      where: { practitionerId: me.id }, select: { holderName: true, holderRut: true, bankName: true, accountType: true, accountLast4: true },
    });
    const unread = await tx.practitionerNotification.findMany({
      where: { practitionerId: me.id, readAt: null }, orderBy: { createdAt: "desc" }, take: 10,
      select: { id: true, title: true, body: true, link: true, createdAt: true },
    });
    return { settlements: rows.map(mapSettlement), account, notifications: unread };
  });
}

export async function settlementDetail(ctx: MonthlyCtx, settlementId: string) {
  const id = uuid.parse(settlementId);
  return withRlsContext(ctx, async (tx) => {
    const m = await tx.monthlySettlement.findUnique({ where: { id } });
    if (!m) throw new SettlementError("NOT_FOUND");
    const [cal] = await tx.$queryRaw<CalendarRow[]>`SELECT * FROM clinical_core.settlement_calendar(${m.period}::date)`;
    const invoices = await tx.$queryRaw<{ id: string; doc_kind: string; folio: bigint; issuer_rut: string; gross_clp: bigint; file_mime: string; extraction: string; status: string; review_note: string | null; received_at: Date }[]>`
      SELECT id, doc_kind, folio, issuer_rut, gross_clp, file_mime, extraction, status, review_note, received_at
        FROM clinical_core.settlement_invoices WHERE settlement_id = ${id}::uuid ORDER BY received_at DESC`;
    const lines = await tx.specialistSettlementLine.findMany({
      where: { monthlySettlementId: id }, orderBy: { createdAt: "asc" },
      select: { id: true, appointmentId: true, isNoShow: true, netCollectedClp: true, period: true, createdAt: true },
    });
    const batch = m.payoutBatchId ? await tx.payoutBatch.findUnique({ where: { id: m.payoutBatchId }, select: { batchNo: true, payOn: true } }).catch(() => null) : null;
    // Readers: el propio profesional o Finanzas; la fila de nómina solo la ve Finanzas.
    await tx.practitionerNotification.updateMany({ where: { refId: id, readAt: null }, data: { readAt: new Date() } }).catch(() => undefined);
    return {
      settlement: mapSettlement(m),
      calendar: cal ? { ...cal, batch1On: day(cal.batch1_on)!, batch2On: day(cal.batch2_on)! } : null,
      invoices: invoices.map((i) => ({ ...i, folio: num(i.folio), gross_clp: num(i.gross_clp) })),
      lines: lines.map((l) => ({ ...l, kind: l.appointmentId === null ? "CUOTA_GRUPAL" : l.isNoShow ? "INASISTENCIA" : "ATENCION" })),
      batch: batch ? { batchNo: batch.batchNo, payOn: day(batch.payOn)! } : null,
    };
  }).catch(mapDbError);
}

const MAX_INVOICE_BYTES = 5 * 1024 * 1024;

/** El profesional sube su BHE o factura exenta (PDF o XML). */
export async function submitInvoice(ctx: MonthlyCtx, settlementId: string, file: { bytes: Uint8Array; name: string }, rawDeclaration: unknown) {
  const id = uuid.parse(settlementId);
  const declared = InvoiceDeclaration.parse(rawDeclaration);
  if (file.bytes.length < 100) throw new SettlementError("INVALID", "El archivo está vacío o incompleto.");
  if (file.bytes.length > MAX_INVOICE_BYTES) throw new SettlementError("INVALID", "El archivo supera 5 MB.");
  const scanner = defaultScanner();
  if (scanner) {
    const r = await scanner.scan(file.bytes, file.name).catch(() => null);
    if (!r) throw new SettlementError("CONFLICT", "No se pudo revisar el archivo. Intenta de nuevo en unos minutos.");
    if (!r.clean) throw new SettlementError("INVALID", "El archivo fue rechazado por el antivirus.");
  } else if (process.env.NODE_ENV === "production") {
    throw new SettlementError("CONFLICT", "La revisión antivirus no está disponible.");
  }
  const x = extractInvoice(file.bytes, declared);
  if ("error" in x) throw new SettlementError("INVALID", x.error);
  const issuerHash = lookupHash(normalizeRut(x.issuerRut), "rut");

  return withRlsContext(ctx, async (tx) => {
    const m = await tx.monthlySettlement.findUnique({ where: { id }, select: { taxRegime: true } });
    if (!m) throw new SettlementError("NOT_FOUND");
    const kind = m.taxRegime === "PROFESSIONAL_SOCIETY" ? "FACTURA_EXENTA" : "BHE";
    const [r] = await tx.$queryRaw<{ invoice_id: string; status: string; batch: string }[]>`
      SELECT * FROM clinical_core.settlement_submit_invoice(${id}::uuid, ${kind}, ${x.folio}::bigint, ${x.issuerRut}, ${issuerHash},
        ${x.receiverRut}, ${x.grossClp}::bigint, ${x.mime}, ${Buffer.from(file.bytes)}::bytea, ${sha256Hex(file.bytes)}, ${x.extraction}, ${x.fieldsVerified})`;
    return { invoiceId: r!.invoice_id, status: r!.status, batch: r!.batch, problems: x.problems };
  }).catch(mapDbError);
}

export async function savePayoutAccount(ctx: MonthlyCtx, input: unknown) {
  const v = PayoutAccountInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const enc = await fieldCipher().encrypt(v.accountNumber, `payout_accounts.account_number:${me.id}`);
    const data = {
      holderName: v.holderName, holderRut: normalizeRut(v.holderRut), bankName: v.bankName, accountType: v.accountType,
      accountNumberEnc: enc, accountLast4: v.accountNumber.replace(/\D/g, "").slice(-4).padStart(4, "0"), updatedAt: new Date(),
    };
    await tx.specialistPayoutAccount.upsert({ where: { practitionerId: me.id }, create: { practitionerId: me.id, ...data }, update: data });
    return { ok: true };
  });
}

export async function invoiceFile(ctx: MonthlyCtx, invoiceId: string) {
  const id = uuid.parse(invoiceId);
  return withRlsContext(ctx, async (tx) => {
    const [f] = await tx.$queryRaw<{ file_mime: string; file_bytes: Uint8Array; folio: bigint; doc_kind: string }[]>`
      SELECT * FROM clinical_core.settlement_invoice_file(${id}::uuid)`;
    if (!f) throw new SettlementError("NOT_FOUND");
    return { mime: f.file_mime, bytes: f.file_bytes, filename: `${f.doc_kind.toLowerCase()}-${num(f.folio)}.${f.file_mime.endsWith("pdf") ? "pdf" : "xml"}` };
  });
}

/* ============================================================ Finanzas */

export async function financeOverview(ctx: MonthlyCtx, period?: string) {
  return withRlsContext(ctx, async (tx) => {
    const periods = await tx.$queryRaw<{ period: Date }[]>`
      SELECT DISTINCT period FROM clinical_core.monthly_settlements ORDER BY period DESC LIMIT 12`;
    const selected = period ?? (periods[0] ? day(periods[0].period)! : null);
    if (!selected) return { periods: [], period: null, settlements: [], pending: [], batches: [], calendar: null };
    const rows = await tx.monthlySettlement.findMany({ where: { period: new Date(`${selected}T00:00:00Z`) }, orderBy: { settlementNo: "asc" } });
    const names = await tx.$queryRaw<{ id: string; display_name: string }[]>`
      SELECT p.id, u.display_name FROM clinical_core.practitioners p JOIN platform.users u ON u.id = p.user_id
       WHERE p.id = ANY(${rows.map((r) => r.practitionerId)}::uuid[])`;
    const name = new Map(names.map((n) => [n.id, n.display_name]));
    const pending = await tx.$queryRaw<{ id: string; settlement_id: string; settlement_no: bigint; doc_kind: string; folio: bigint; issuer_rut: string; gross_clp: bigint; extraction: string; received_at: Date; practitioner_id: string }[]>`
      SELECT i.id, i.settlement_id, m.settlement_no, i.doc_kind, i.folio, i.issuer_rut, i.gross_clp, i.extraction, i.received_at, m.practitioner_id
        FROM clinical_core.settlement_invoices i JOIN clinical_core.monthly_settlements m ON m.id = i.settlement_id
       WHERE i.status = 'PENDING_REVIEW' ORDER BY i.received_at`;
    const batches = await tx.payoutBatch.findMany({ orderBy: [{ period: "desc" }, { batchNo: "asc" }], take: 12 });
    const [cal] = await tx.$queryRaw<CalendarRow[]>`SELECT * FROM clinical_core.settlement_calendar(${selected}::date)`;
    return {
      periods: periods.map((p) => day(p.period)!), period: selected,
      settlements: rows.map((r) => ({ ...mapSettlement(r), practitionerName: name.get(r.practitionerId) ?? "—" })),
      pending: pending.map((p) => ({ ...p, settlement_no: num(p.settlement_no), folio: num(p.folio), gross_clp: num(p.gross_clp), name: name.get(p.practitioner_id) ?? "Profesional" })),
      batches: batches.map((b) => ({ id: b.id, period: day(b.period)!, batchNo: b.batchNo, payOn: day(b.payOn)!, settlements: b.settlements, totalLiquidoClp: num(b.totalLiquidoClp), exportedAt: b.exportedAt })),
      calendar: cal ? { ...cal, batch1On: day(cal.batch1_on)!, batch2On: day(cal.batch2_on)! } : null,
    };
  });
}

export const ReviewInput = z.object({ approve: z.boolean(), note: z.string().trim().max(300).default("") });

export async function reviewInvoice(ctx: MonthlyCtx, invoiceId: string, input: unknown) {
  const id = uuid.parse(invoiceId);
  const v = ReviewInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`SELECT clinical_core.settlement_review_invoice(${id}::uuid, ${v.approve}, ${v.note || null})`;
    return { ok: true };
  }).catch(mapDbError);
}

/** Nómina en CSV. Descifra los números de cuenta solo aquí, para Finanzas. */
export async function exportBatch(ctx: MonthlyCtx, batchId: string, format: "bci" | "csv" = "bci") {
  const id = uuid.parse(batchId);
  const rows = await withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ settlement_no: bigint; holder_name: string | null; holder_rut: string | null; bank_name: string | null; account_type: string | null;
      account_number_enc: Uint8Array | null; email: string; liquido_clp: bigint; glosa: string; has_account: boolean; practitioner_id: string; invoice_folio: bigint | null }[]>`
      SELECT * FROM clinical_core.payout_batch_rows(${id}::uuid)`,
  ).catch(mapDbError);
  const cipher = fieldCipher();
  const out: (PayoutRow & { invoiceFolio: string | null })[] = [];
  const missing: number[] = [];
  for (const r of rows) {
    if (!r.has_account || !r.account_number_enc) { missing.push(num(r.settlement_no)); continue; }
    out.push({
      settlementNo: String(r.settlement_no), holderRut: r.holder_rut!, holderName: r.holder_name!, bankName: r.bank_name!, accountType: r.account_type!,
      accountNumber: await cipher.decryptString(r.account_number_enc, `payout_accounts.account_number:${r.practitioner_id}`),
      email: r.email, liquidoClp: num(r.liquido_clp), glosa: r.glosa, invoiceFolio: r.invoice_folio === null ? null : String(r.invoice_folio),
    });
  }
  if (format === "csv") return { kind: "csv" as const, body: Buffer.from(`\uFEFF${payoutCsv(out)}`, "utf8"), missingAccounts: missing, unknownBanks: [] as string[], chargeAccountMissing: false };
  const chargeAccount = (process.env.BCI_CHARGE_ACCOUNT ?? "").trim();
  const bci = bciPayrollRows(chargeAccount, out);
  return {
    kind: "xlsx" as const,
    body: buildXlsx("Nomina", bci.rows),
    missingAccounts: missing,
    unknownBanks: bci.unknownBanks,
    chargeAccountMissing: chargeAccount === "",
  };
}
