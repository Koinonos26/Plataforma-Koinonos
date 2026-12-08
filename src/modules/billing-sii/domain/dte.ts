/**
 * Documentos tributarios electrónicos (DTE) del SII, sin dependencias.
 *
 *   - Lectura del CAF (Código de Autorización de Folios) que entrega el SII:
 *     tipo, rango, RUT emisor, el nodo <CAF> y la llave privada RSASK.
 *   - Timbre electrónico (TED): <DD> con los datos clave + el <CAF>, firmado
 *     con la llave del CAF (RSA-SHA1, como exige el formato del SII). Es lo
 *     que se imprime como PDF417 en la representación impresa.
 *   - XML del documento: factura afecta 33, factura exenta 34, boleta exenta
 *     41 y nota de crédito 61 (con referencia al documento que corrige).
 *
 * La firma XMLDSig del documento y del sobre (EnvioDTE / EnvioBOLETA) usa el
 * certificado digital del representante legal: la hace el proveedor DTE
 * autorizado al recibir el XML timbrado (ver infrastructure/provider.ts).
 */
import { createSign, createVerify } from "node:crypto";

export type DteType = 33 | 34 | 41 | 61;
export const DTE_TYPES: readonly DteType[] = [33, 34, 41, 61];
export const dteTypeLabel: Record<DteType, string> = {
  33: "Factura electrónica",
  34: "Factura no afecta o exenta electrónica",
  41: "Boleta exenta electrónica",
  61: "Nota de crédito electrónica",
};

/** RUT genérico del SII para boletas sin receptor identificado. */
export const ANONYMOUS_RECEIVER_RUT = "66666666-6";
export const IVA_RATE = 0.19;

export class DteError extends Error {
  constructor(readonly code: "CAF_INVALID" | "CAF_MISMATCH" | "AMOUNTS" | "ISSUER_NOT_CONFIGURED" | "REFERENCE_MISSING", message?: string) {
    super(message ?? code);
  }
}

/* -------------------------------------------------------------------------- */
/* CAF                                                                         */
/* -------------------------------------------------------------------------- */

export interface ParsedCaf {
  issuerRut: string;
  dteType: number;
  from: number;
  to: number;
  authorizedOn: string;
  /** Nodo <CAF ...>...</CAF> tal como viene (va dentro del TED). */
  cafNode: string;
  /** Llave privada PEM para firmar el TED. */
  privateKeyPem: string;
}

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1]!.trim() : null;
};

export function parseCaf(xml: string): ParsedCaf {
  const cafNode = /<CAF\b[^>]*>[\s\S]*?<\/CAF>/.exec(xml)?.[0];
  const rsask = tag(xml, "RSASK");
  const da = cafNode ? tag(cafNode, "DA") : null;
  if (!cafNode || !rsask || !da) throw new DteError("CAF_INVALID", "El archivo no es un CAF del SII (faltan CAF, DA o RSASK).");
  const re = tag(da, "RE");
  const td = Number(tag(da, "TD"));
  const from = Number(tag(da, "D"));
  const to = Number(tag(da, "H"));
  const fa = tag(da, "FA") ?? "";
  if (!re || !Number.isInteger(td) || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
    throw new DteError("CAF_INVALID", "El CAF no trae RUT, tipo o rango válidos.");
  }
  if (!/BEGIN (RSA )?PRIVATE KEY/.test(rsask)) throw new DteError("CAF_INVALID", "La llave RSASK del CAF no es una llave privada.");
  // Sin saltos ni sangrías entre etiquetas: así se firma y se imprime.
  return { issuerRut: re.toUpperCase(), dteType: td, from, to, authorizedOn: fa, cafNode: flatten(cafNode), privateKeyPem: rsask };
}

/** Quita saltos de línea e indentación entre etiquetas. */
export function flatten(xml: string): string {
  return xml.replace(/>\s+</g, "><").trim();
}

/* -------------------------------------------------------------------------- */
/* Texto y montos                                                              */
/* -------------------------------------------------------------------------- */

/** Escapa y normaliza a lo que admite ISO-8859-1 (el SII rechaza otros caracteres). */
export function xmlText(v: string, max?: number): string {
  let s = v.normalize("NFC").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  s = s.replace(/[^\x20-\x7E -ÿ]/g, "");
  if (max) s = s.slice(0, max);
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export interface DteAmounts { net: number; exempt: number; iva: number; total: number }

/** Reglas de montos por tipo (las mismas que valida el SII). */
export function checkAmounts(type: DteType, a: DteAmounts, referencedType?: number | null): void {
  const ints = [a.net, a.exempt, a.iva, a.total].every((x) => Number.isInteger(x) && x >= 0);
  const base = type === 61 ? referencedType ?? null : type;
  let ok = ints && a.total > 0;
  if (base === 33) ok &&= a.exempt === 0 && a.net + a.iva === a.total && Math.abs(Math.round(a.net * IVA_RATE) - a.iva) <= 1;
  else if (base === 34 || base === 41) ok &&= a.net === 0 && a.iva === 0 && a.exempt === a.total;
  else ok = false;
  if (!ok) throw new DteError("AMOUNTS", `Montos inconsistentes para el tipo ${type}.`);
}

/* -------------------------------------------------------------------------- */
/* Timbre electrónico (TED)                                                    */
/* -------------------------------------------------------------------------- */

export interface TedInput {
  issuerRut: string;
  type: DteType;
  folio: number;
  issuedOn: string; // AAAA-MM-DD
  receiverRut: string;
  receiverName: string;
  total: number;
  firstItem: string;
  timestamp: string; // AAAA-MM-DDTHH:MM:SS
}

export function tedDD(t: TedInput, caf: ParsedCaf): string {
  return (
    `<DD><RE>${t.issuerRut}</RE><TD>${t.type}</TD><F>${t.folio}</F><FE>${t.issuedOn}</FE>` +
    `<RR>${t.receiverRut}</RR><RSR>${xmlText(t.receiverName, 40)}</RSR><MNT>${t.total}</MNT>` +
    `<IT1>${xmlText(t.firstItem, 40)}</IT1>${caf.cafNode}<TSTED>${t.timestamp}</TSTED></DD>`
  );
}

/** Firma RSA-SHA1 del DD (bytes ISO-8859-1) con la llave del CAF. */
export function signTed(dd: string, privateKeyPem: string): string {
  return createSign("RSA-SHA1").update(Buffer.from(dd, "latin1")).sign(privateKeyPem, "base64");
}

export function verifyTed(dd: string, signature: string, publicKeyPem: string): boolean {
  return createVerify("RSA-SHA1").update(Buffer.from(dd, "latin1")).verify(publicKeyPem, signature, "base64");
}

export function buildTed(t: TedInput, caf: ParsedCaf): string {
  if (caf.dteType !== t.type || t.folio < caf.from || t.folio > caf.to || caf.issuerRut !== t.issuerRut.toUpperCase()) {
    throw new DteError("CAF_MISMATCH", `El folio ${t.folio} tipo ${t.type} no corresponde al CAF ${caf.dteType} ${caf.from}-${caf.to}.`);
  }
  const dd = tedDD(t, caf);
  return `<TED version="1.0">${dd}<FRMT algoritmo="SHA1withRSA">${signTed(dd, caf.privateKeyPem)}</FRMT></TED>`;
}

/* -------------------------------------------------------------------------- */
/* Documento                                                                   */
/* -------------------------------------------------------------------------- */

export interface IssuerData {
  rut: string;
  legalName: string;
  /** Giro (actividad) como figura en el SII. */
  activity: string;
  /** Código de actividad económica (Acteco). */
  acteco: string;
  address: string;
  commune: string;
}

export interface DteDocumentInput {
  id: string;
  type: DteType;
  folio: number;
  issuedOn: string;
  amounts: DteAmounts;
  description: string;
  receiverRut: string | null;
  receiverName: string | null;
  /** code: 1 anula el documento completo; 3 corrige montos (devolución parcial). */
  reference?: { type: number; folio: number; date: string; reason: string; code: 1 | 3 } | null;
}

/** Hora de Chile en formato SII (sin zona). */
export function chileTimestamp(d: Date): string {
  return d.toLocaleString("sv-SE", { timeZone: "America/Santiago" }).replace(" ", "T");
}
export function chileDate(d: Date): string {
  return d.toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });
}

/**
 * XML del DTE timbrado (sin la firma XMLDSig, que agrega el proveedor).
 * Las boletas (41) usan los nombres de emisor del formato de boleta.
 */
export function buildDteXml(doc: DteDocumentInput, issuer: IssuerData, caf: ParsedCaf, now = new Date()): string {
  const refType = doc.reference?.type ?? null;
  if (doc.type === 61 && !doc.reference) throw new DteError("REFERENCE_MISSING", "La nota de crédito necesita el documento de referencia.");
  checkAmounts(doc.type, doc.amounts, refType);
  const boleta = doc.type === 41 || (doc.type === 61 && refType === 41);
  const receiverRut = doc.receiverRut ?? ANONYMOUS_RECEIVER_RUT;
  const receiverName = doc.receiverName ?? (receiverRut === ANONYMOUS_RECEIVER_RUT ? "Sin receptor" : "Receptor");
  const item = doc.description;
  const ted = buildTed(
    { issuerRut: issuer.rut, type: doc.type, folio: doc.folio, issuedOn: doc.issuedOn, receiverRut, receiverName, total: doc.amounts.total, firstItem: item, timestamp: chileTimestamp(now) },
    caf,
  );
  const docId = `KOI_T${doc.type}F${doc.folio}`;
  const idDoc = boleta
    ? `<IdDoc><TipoDTE>${doc.type}</TipoDTE><Folio>${doc.folio}</Folio><FchEmis>${doc.issuedOn}</FchEmis><IndServicio>3</IndServicio></IdDoc>`
    : `<IdDoc><TipoDTE>${doc.type}</TipoDTE><Folio>${doc.folio}</Folio><FchEmis>${doc.issuedOn}</FchEmis></IdDoc>`;
  const emisor = boleta
    ? `<Emisor><RUTEmisor>${issuer.rut}</RUTEmisor><RznSocEmisor>${xmlText(issuer.legalName, 100)}</RznSocEmisor><GiroEmisor>${xmlText(issuer.activity, 80)}</GiroEmisor><DirOrigen>${xmlText(issuer.address, 70)}</DirOrigen><CmnaOrigen>${xmlText(issuer.commune, 20)}</CmnaOrigen></Emisor>`
    : `<Emisor><RUTEmisor>${issuer.rut}</RUTEmisor><RznSoc>${xmlText(issuer.legalName, 100)}</RznSoc><GiroEmis>${xmlText(issuer.activity, 80)}</GiroEmis><Acteco>${issuer.acteco}</Acteco><DirOrigen>${xmlText(issuer.address, 70)}</DirOrigen><CmnaOrigen>${xmlText(issuer.commune, 20)}</CmnaOrigen></Emisor>`;
  const receptor = `<Receptor><RUTRecep>${receiverRut}</RUTRecep><RznSocRecep>${xmlText(receiverName, 100)}</RznSocRecep></Receptor>`;
  const afecta = doc.type === 33 || (doc.type === 61 && refType === 33);
  const totales = afecta
    ? `<Totales><MntNeto>${doc.amounts.net}</MntNeto><TasaIVA>19</TasaIVA><IVA>${doc.amounts.iva}</IVA><MntTotal>${doc.amounts.total}</MntTotal></Totales>`
    : `<Totales><MntExe>${doc.amounts.exempt}</MntExe><MntTotal>${doc.amounts.total}</MntTotal></Totales>`;
  const lineAmount = afecta ? doc.amounts.net : doc.amounts.exempt;
  const detalle = `<Detalle><NroLinDet>1</NroLinDet>${afecta ? "" : "<IndExe>1</IndExe>"}<NmbItem>${xmlText(item, 80)}</NmbItem><QtyItem>1</QtyItem><PrcItem>${lineAmount}</PrcItem><MontoItem>${lineAmount}</MontoItem></Detalle>`;
  const referencia = doc.reference
    ? `<Referencia><NroLinRef>1</NroLinRef><TpoDocRef>${doc.reference.type}</TpoDocRef><FolioRef>${doc.reference.folio}</FolioRef><FchRef>${doc.reference.date}</FchRef>` +
      `<CodRef>${doc.reference.code}</CodRef><RazonRef>${xmlText(doc.reference.reason, 90)}</RazonRef></Referencia>`
    : "";
  return (
    `<?xml version="1.0" encoding="ISO-8859-1"?>` +
    `<DTE version="1.0"><Documento ID="${docId}"><Encabezado>${idDoc}${emisor}${receptor}${totales}</Encabezado>${detalle}${referencia}${ted}` +
    `<TmstFirma>${chileTimestamp(now)}</TmstFirma></Documento></DTE>`
  );
}

/** Lo que el SII exige del emisor antes de emitir: sin esto el despacho no parte. */
export function issuerFromEnv(issuer: "SPA" | "FOUNDATION", env: Record<string, string | undefined> = process.env, legalName: string): IssuerData {
  const p = issuer === "SPA" ? "SII_SPA" : "SII_FOUNDATION";
  const rut = (env[`${p}_RUT`] ?? "").replace(/\./g, "").toUpperCase();
  const data = {
    rut,
    legalName,
    activity: env[`${p}_GIRO`] ?? "",
    acteco: env[`${p}_ACTECO`] ?? "",
    address: env[`${p}_ADDRESS`] ?? "",
    commune: env[`${p}_COMMUNE`] ?? "",
  };
  const missing = Object.entries(data).filter(([, v]) => !v).map(([k]) => k);
  if (!/^[0-9]{1,8}-[0-9K]$/.test(rut) || missing.length) {
    throw new DteError("ISSUER_NOT_CONFIGURED", `Faltan datos del emisor ${issuer}: ${missing.join(", ") || "RUT inválido"}.`);
  }
  return data;
}
