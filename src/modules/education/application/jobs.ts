/**
 * Procesos programados del Portal C (contexto SYSTEM, rol koinonos_jobs).
 */
import { withSystemContext } from "@/lib/db/jobs";

/** Cada hora: casos de protocolo con un plazo vencido pasan a OVERDUE. */
export async function runProtocolOverdue() {
  const r = await withSystemContext((tx) => tx.$queryRaw<{ n: number }[]>`SELECT education.mark_overdue_protocols() AS n`);
  return { markedOverdue: r[0]?.n ?? 0 };
}

/** Diario: vence los códigos Fast-Track que nadie canjeó. */
export async function runReferralExpiry() {
  const r = await withSystemContext((tx) => tx.$queryRaw<{ n: number }[]>`SELECT education.expire_school_referrals() AS n`);
  return { expired: r[0]?.n ?? 0 };
}

/** Día 1 de cada mes: carpeta PME/SEP del mes anterior de cada colegio. */
export async function runSepFolders() {
  const r = await withSystemContext((tx) => tx.$queryRaw<{ n: number }[]>`SELECT education.generate_previous_month_folders() AS n`, 300_000);
  return { schools: r[0]?.n ?? 0 };
}

export const educationJobs = {
  "protocols-overdue": () => runProtocolOverdue(),
  "referrals-expire": () => runReferralExpiry(),
  "sep-folders": () => runSepFolders(),
} as const;
