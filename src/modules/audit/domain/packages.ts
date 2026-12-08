/**
 * Los 4 paquetes oficiales de auditoría. Cada uno es un ZIP con un CSV por
 * conjunto de datos y un manifest.json con el SHA-256 de cada archivo. Los
 * conjuntos vienen de audit_core.export_dataset(), que no entrega contenido
 * clínico, nombres ni RUT.
 */
import { createHash } from "node:crypto";

export const AUDIT_PACKAGES = {
  SANITARIA: {
    label: "Sanitaria (Superintendencia de Salud, Ley 20.584)",
    datasets: ["chain_verification", "audit_log_clinical", "consents", "addenda", "rom", "urgent_referrals"],
  },
  EDUCACIONAL: {
    label: "Educacional (Superintendencia de Educación, SEP/PME)",
    datasets: ["chain_verification", "audit_log_education", "screenings", "trainings", "protocols", "pme_folders"],
  },
  TRIBUTARIA: {
    label: "Tributaria y financiera (SII)",
    datasets: ["chain_verification", "audit_log_billing", "payments_dte_reconciliation", "dte_issued", "caf_folios", "f29_drafts", "settlements"],
  },
  PRIVACIDAD: {
    label: "Privacidad y ética (Ley 21.719, k-anonimato)",
    datasets: ["chain_verification", "audit_log_privacy", "k_anonymity", "isolation", "arcop", "blind_invoices"],
  },
} as const;

export type AuditPackage = keyof typeof AUDIT_PACKAGES;

export function isAuditPackage(v: string): v is AuditPackage {
  return Object.hasOwn(AUDIT_PACKAGES, v);
}

export const sha256Hex = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export interface ManifestFile { name: string; rows: number; sha256: string }

export interface PackageManifest {
  package: AuditPackage;
  label: string;
  from: string;
  to: string;
  generatedAt: string;
  chainOk: boolean;
  /** Primera fila alterada de la bitácora, si la cadena está rota. */
  chainBrokenAt: number | null;
  files: ManifestFile[];
  note: string;
}

export function buildManifest(p: AuditPackage, from: Date, to: Date, generatedAt: Date, files: ManifestFile[], brokenSeq: number | null): PackageManifest {
  return {
    package: p,
    label: AUDIT_PACKAGES[p].label,
    from: from.toISOString(),
    to: to.toISOString(),
    generatedAt: generatedAt.toISOString(),
    chainOk: brokenSeq === null,
    chainBrokenAt: brokenSeq,
    files,
    note: "Para verificar: calcule SHA-256 de cada archivo y compárelo con este manifiesto. El hash del ZIP queda registrado en la bitácora WORM (AUDIT_PACKAGE_EXPORTED).",
  };
}

/** Periodo por defecto: los 12 meses anteriores al día de hoy. */
export function parsePeriod(desde: string | null, hasta: string | null, now = new Date()): { from: Date; to: Date } | null {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const to = hasta && re.test(hasta) ? new Date(`${hasta}T23:59:59.999-03:00`) : now;
  const from = desde && re.test(desde) ? new Date(`${desde}T00:00:00-03:00`) : new Date(to.getTime() - 365 * 86400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return null;
  if (to.getTime() - from.getTime() > 3 * 366 * 86400_000) return null;
  return { from, to };
}
