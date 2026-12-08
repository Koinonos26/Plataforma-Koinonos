/**
 * Ciclo mensual de liquidación y pago a profesionales (regla aprobada 07-12-2026).
 *
 * Reglas puras: fórmula en orden tributario SII, glosa obligatoria, calendario
 * del ciclo y lectura de la BHE o factura exenta que sube el profesional.
 * La base de datos (clinical_core.settlement_compute, settlement_calendar,
 * settlement_submit_invoice y settlement_run_batch) es la fuente de verdad;
 * estas funciones deben dar el mismo resultado y se prueban contra ella.
 */
import { inflateSync } from "node:zlib";
import { z } from "zod";
import { dte, specialistCompensation as sc } from "@/config/koinonos.config";
import { cleanRut, computeDv, isValidRut } from "@/lib/security/rut";
import { bankCode, isKnownBank } from "./banks";

export type MonthlyStatus = "OPEN" | "CLOSED" | "NOTICE_SENT" | "INVOICE_RECEIVED" | "PAID_BATCH_1" | "PAID_BATCH_2" | "ROLLED_OVER";
export const monthlyStatusLabel: Record<MonthlyStatus, string> = {
  OPEN: "Mes en curso",
  CLOSED: "Cerrada",
  NOTICE_SENT: "Esperando tu boleta",
  INVOICE_RECEIVED: "Boleta recibida",
  PAID_BATCH_1: "Pagada en Lote 1",
  PAID_BATCH_2: "Pagada en Lote 2",
  ROLLED_OVER: "Pasa al Lote 1 del mes siguiente",
};

/**
 * total_atenciones   suma de boletas efectivamente recaudadas (sin descontar pasarela)
 * descuento          total × (1 − tier)
 * bruto boleta       total − descuento (lo que el profesional emite)
 * retención SII      bruto × tasa del año si BHE; 0 si Sociedad de Profesionales
 * líquido            bruto − retención
 */
export function settlementAmounts(totalAtencionesClp: number, tierPct: number, retentionPct: number) {
  const descuento = Math.round((totalAtencionesClp * (100 - tierPct)) / 100);
  const bruto = totalAtencionesClp - descuento;
  const retencion = Math.round((bruto * retentionPct) / 100);
  return { totalAtencionesClp, tierPct, descuentoPlataformaClp: descuento, montoBrutoBoletaClp: bruto, retentionPct, retencionSiiClp: retencion, liquidoAPagarClp: bruto - retencion };
}

/** Tasa de retención BHE del año de emisión de la boleta (mes siguiente al período). */
export function retentionForPeriod(period: string, regime: "BHE" | "PROFESSIONAL_SOCIETY"): number {
  if (regime === "PROFESSIONAL_SOCIETY") return sc.professionalSocietyRetentionPct;
  const [y, m] = period.split("-").map(Number) as [number, number];
  const issueYear = m === 12 ? y + 1 : y;
  const years = Object.keys(sc.bheRetentionPctByYear).map(Number).sort((a, b) => a - b);
  const pick = years.filter((x) => x <= issueYear).pop() ?? years[0]!;
  return sc.bheRetentionPctByYear[pick]!;
}

const months = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export const monthLabel = (period: string) => {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return `${months[m - 1]} ${y}`;
};

export function specialtyLabel(profession: string): string {
  const p = profession.toLowerCase();
  if (p.includes("psiquiatr")) return "Psiquiatría";
  if (/(médic|medic|mev|estilo de vida)/.test(p)) return "Medicina del Estilo de Vida";
  return "Psicología";
}

export function glosa(profession: string, period: string, settlementNo: number | bigint): string {
  return sc.monthlyCycle.glosaTemplate
    .replace("{especialidad}", specialtyLabel(profession))
    .replace("{mes}", monthLabel(period))
    .replace("{id}", String(settlementNo));
}

/** RUT de Koinonos SpA, receptor de las boletas. */
export const koinonosRut = dte.issuers.SPA.rut;

/** 78.432.617-9 → 78432617-9 (mismo formato que billing.norm_rut). */
export function normRut(input: string): string {
  const c = cleanRut(input);
  return `${c.slice(0, -1).replace(/^0+/, "")}-${c.slice(-1)}`;
}

/* ------------------------------------------------------------------ boleta */

export const InvoiceDeclaration = z.object({
  folio: z.coerce.number().int().positive().max(9_999_999_999),
  /** Monto bruto declarado: debe coincidir exactamente con el de la liquidación. */
  grossClp: z.coerce.number().int().positive(),
  issuerRut: z.string().trim().refine(isValidRut, "RUT del emisor inválido."),
});
export type InvoiceDeclaration = z.infer<typeof InvoiceDeclaration>;

export interface ExtractedInvoice {
  extraction: "XML" | "PDF_TEXT" | "DECLARED";
  /** true si el receptor y el monto salieron del propio documento. */
  fieldsVerified: boolean;
  folio: number;
  issuerRut: string;
  receiverRut: string;
  grossClp: number;
  mime: "application/pdf" | "application/xml";
  problems: string[];
}

const tag = (xml: string, names: string[]): string | null => {
  for (const n of names) {
    const m = new RegExp(`<(?:[A-Za-z0-9_]+:)?${n}\\b[^>]*>\\s*([^<]+?)\\s*</(?:[A-Za-z0-9_]+:)?${n}>`, "i").exec(xml);
    if (m?.[1]) return m[1].trim();
  }
  return null;
};
const toInt = (s: string | null) => (s === null ? null : Number.parseInt(s.replace(/[.\s$]/g, "").replace(/,\d+$/, ""), 10));

/**
 * XML de DTE (factura exenta tipo 34) o de BHE: RUTEmisor, RUTRecep, Folio y
 * el monto bruto (MntExe / MntTotal en DTE; TotalHonorarios / MontoBruto en BHE).
 */
export function parseInvoiceXml(xml: string): Omit<ExtractedInvoice, "mime" | "extraction" | "fieldsVerified" | "problems"> | null {
  const issuer = tag(xml, ["RUTEmisor", "RutEmisor", "RUT_EMISOR"]);
  const receiver = tag(xml, ["RUTRecep", "RutReceptor", "RUT_RECEPTOR", "RutRecep"]);
  const folio = toInt(tag(xml, ["Folio", "NroBoleta", "NumeroBoleta"]));
  const gross = toInt(tag(xml, ["TotalHonorarios", "MontoBruto", "MntExe", "MntTotal"]));
  if (!issuer || !receiver || !folio || !gross) return null;
  return { issuerRut: normRut(issuer), receiverRut: normRut(receiver), folio, grossClp: gross };
}

/**
 * Texto de un PDF sin dependencias: descomprime los flujos FlateDecode y junta
 * las cadenas de los operadores Tj/TJ. Sirve para comprobar que el RUT del
 * receptor y el monto aparecen en el documento; si no se encuentran, la
 * boleta queda en revisión de Finanzas (no se rechaza).
 */
export function pdfText(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  const raw = buf.toString("latin1");
  const parts: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const chunk = buf.subarray(start, end);
    let text: string;
    try { text = inflateSync(chunk).toString("latin1"); } catch { text = chunk.toString("latin1"); }
    for (const s of text.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:[^\]])*)\]\s*TJ/g)) {
      if (s[1] !== undefined) parts.push(unescapePdf(s[1]));
      else if (s[2] !== undefined) parts.push([...s[2].matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((x) => unescapePdf(x[1] ?? "")).join(""));
    }
    re.lastIndex = end;
  }
  return parts.join(" ");
}
const unescapePdf = (s: string) => s.replace(/\\([nrtbf()\\])/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t", b: "", f: "", "(": "(", ")": ")", "\\": "\\" })[c] ?? c)
  .replace(/\\(\d{1,3})/g, (_, o: string) => String.fromCharCode(Number.parseInt(o, 8)));

const digits = (s: string) => s.replace(/[^0-9kK]/g, "").toUpperCase();

/** ¿Aparecen el RUT del receptor y el monto bruto en el texto del PDF? */
export function pdfMentions(text: string, receiverRut: string, grossClp: number): { receiver: boolean; amount: boolean } {
  const flat = digits(text);
  const rut = digits(receiverRut);
  const amountFormats = [grossClp.toLocaleString("es-CL"), String(grossClp)];
  return {
    receiver: flat.includes(rut),
    amount: amountFormats.some((a) => new RegExp(`(^|[^0-9.])${a.replace(/\./g, "\\.")}([^0-9]|$)`).test(text)),
  };
}

const isPdf = (b: Uint8Array) => b.length > 5 && Buffer.from(b.subarray(0, 5)).toString("latin1") === "%PDF-";
const isXml = (b: Uint8Array) => /^\s*(<\?xml|<)/.test(Buffer.from(b.subarray(0, 200)).toString("utf8"));

/**
 * Lee el documento subido. XML: los datos salen del archivo y deben coincidir
 * con lo declarado. PDF: se verifica que el receptor y el monto aparezcan en
 * el texto; si no se pueden leer, se usan los datos declarados y la boleta
 * queda para revisión de Finanzas.
 */
export function extractInvoice(bytes: Uint8Array, declared: InvoiceDeclaration): ExtractedInvoice | { error: string } {
  const problems: string[] = [];
  if (isXml(bytes) && !isPdf(bytes)) {
    const x = parseInvoiceXml(Buffer.from(bytes).toString("utf8"));
    if (!x) return { error: "No se pudieron leer RUT emisor, RUT receptor, folio y monto del XML." };
    if (x.folio !== declared.folio) problems.push("El folio del XML no coincide con el declarado.");
    if (normRut(declared.issuerRut) !== x.issuerRut) problems.push("El RUT emisor del XML no coincide con el declarado.");
    if (x.grossClp !== declared.grossClp) problems.push("El monto del XML no coincide con el declarado.");
    if (problems.length) return { error: problems.join(" ") };
    return { ...x, extraction: "XML", fieldsVerified: true, mime: "application/xml", problems };
  }
  if (!isPdf(bytes)) return { error: "Sube la boleta en PDF o XML." };
  const text = pdfText(bytes);
  const seen = pdfMentions(text, koinonosRut, declared.grossClp);
  const fieldsVerified = seen.receiver && seen.amount;
  if (!seen.receiver) problems.push("No se encontró el RUT de Koinonos SpA en el PDF.");
  if (!seen.amount) problems.push("No se encontró el monto bruto en el PDF.");
  return {
    extraction: text.trim() ? "PDF_TEXT" : "DECLARED", fieldsVerified, folio: declared.folio, issuerRut: normRut(declared.issuerRut),
    receiverRut: normRut(koinonosRut), grossClp: declared.grossClp, mime: "application/pdf", problems,
  };
}

/** Un RUT con DV calculado (para pruebas y semillas). */
export const rutWithDv = (body: string) => `${body}-${computeDv(body)}`;

export interface PayoutRow {
  settlementNo: string; holderRut: string; holderName: string; bankName: string; accountType: string; accountNumber: string; email: string; liquidoClp: number; glosa: string;
}

/**
 * Nómina para "Pago de Nóminas en Línea" de BCI (Excel). Columnas en el orden
 * de la plantilla BCI de transferencias:
 *   Nº Cuenta de Cargo | Nº Cuenta de Destino | Banco Destino | Rut Beneficiario |
 *   Dig. Verif. Beneficiario | Nombre Beneficiario | Monto Transferencia |
 *   Nro.Factura Boleta | Nº Orden de Compra | Tipo de Pago | Mensaje Destinatario |
 *   Email Destinatario | Cuenta Destino inscrita como
 * La cuenta de cargo es la cuenta corriente BCI de Koinonos (BCI_CHARGE_ACCOUNT).
 * Plantilla tomada de una fuente secundaria: validar con el ejecutivo BCI.
 */
export const BCI_PAYROLL_HEADER = [
  "Nº Cuenta de Cargo", "Nº Cuenta de Destino", "Banco Destino", "Rut Beneficiario", "Dig. Verif. Beneficiario", "Nombre Beneficiario",
  "Monto Transferencia", "Nro.Factura Boleta (1)", "Nº Orden de Compra(1)", "Tipo de Pago(2)", "Mensaje Destinatario (3)",
  "Email Destinatario(3)", "Cuenta Destino inscrita como(4)",
] as const;

/** Número de cuenta como número si no pierde ceros a la izquierda. */
const accountCell = (v: string): string | number => {
  const digits = v.replace(/-/g, "");
  return /^[1-9][0-9]{0,14}$/.test(digits) ? Number(digits) : digits;
};

export function bciPayrollRows(chargeAccount: string, rows: (PayoutRow & { invoiceFolio?: string | null })[]): { rows: (string | number | null)[][]; unknownBanks: string[] } {
  const out: (string | number | null)[][] = [[...BCI_PAYROLL_HEADER]];
  const unknownBanks: string[] = [];
  for (const r of rows) {
    const code = bankCode(r.bankName);
    if (code === null) { unknownBanks.push(r.settlementNo); continue; }
    const [body, dv] = normRut(r.holderRut).split("-") as [string, string];
    out.push([
      accountCell(chargeAccount), accountCell(r.accountNumber), code, Number(body), dv, r.holderName.slice(0, 60), r.liquidoClp,
      r.invoiceFolio ?? null, r.settlementNo, "OTR", r.glosa.slice(0, 60), r.email, r.holderName.slice(0, 60),
    ]);
  }
  return { rows: out, unknownBanks };
}

/** Nómina en CSV genérico (separador ;): adaptable al formato de carga de cada banco. */
export function payoutCsv(rows: { settlementNo: string; holderRut: string; holderName: string; bankName: string; accountType: string; accountNumber: string; email: string; liquidoClp: number; glosa: string }[]): string {
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ["liquidacion", "rut_beneficiario", "nombre", "banco", "tipo_cuenta", "numero_cuenta", "email", "monto", "glosa"];
  return [head.join(";"), ...rows.map((r) => [r.settlementNo, r.holderRut, r.holderName, r.bankName, r.accountType, r.accountNumber, r.email, String(r.liquidoClp), r.glosa].map(esc).join(";"))].join("\n") + "\n";
}

export const PayoutAccountInput = z.object({
  holderName: z.string().trim().min(3).max(120),
  holderRut: z.string().trim().refine(isValidRut, "RUT inválido."),
  bankName: z.string().trim().min(3).max(60).refine(isKnownBank, "Elige un banco de la lista."),
  accountType: z.enum(["CORRIENTE", "VISTA", "RUT", "AHORRO"]),
  accountNumber: z.string().trim().regex(/^[0-9-]{4,20}$/, "Número de cuenta inválido."),
});
export const accountTypeLabel = { CORRIENTE: "Cuenta corriente", VISTA: "Cuenta vista", RUT: "CuentaRUT", AHORRO: "Cuenta de ahorro" } as const;
