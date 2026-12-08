/** Procesos programados de la Ola 1 (contexto SYSTEM, rol koinonos_jobs). */
import { withSystemContext } from "@/lib/db/jobs";
import { flag } from "@/lib/flags";

/** Cada 15 minutos: activaciones de crisis sin primer contacto con SLA vencido → incidente operativo. */
export async function runCrisisSla() {
  if (!(await flag("ola1.crisis_grief"))) return { skipped: "ola1.crisis_grief apagado" };
  const r = await withSystemContext((tx) => tx.$queryRaw<{ n: number }[]>`SELECT clinical_core.flag_crisis_sla_breaches() AS n`);
  return { incidents: r[0]?.n ?? 0 };
}

export const ola1Jobs = { "crisis-sla": () => runCrisisSla() } as const;
