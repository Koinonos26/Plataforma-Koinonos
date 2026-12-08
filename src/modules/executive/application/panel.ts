/** Panel ejecutivo: KPI del mes y proyección de caja. */
import { withRlsContext } from "@/lib/db/rls";
import type { UserRole } from "@/generated/prisma/enums";
import { ringFencingPsychiatryIJ, specialistCompensation, tax } from "@/config/koinonos.config";
import { churnPct, projectCashFlow } from "../domain/cashflow";

export interface ExecutiveCtx { userId: string; role: UserRole }

export interface ExecutiveKpis {
  mrr_clp: number;
  active_plans: Record<string, number>;
  collected_clp: number;
  collected_by_gateway: Record<string, number>;
  pat: { base: number; churned: number; in_retry: number };
  occupancy: { profession: string; available_min: number; booked_min: number; pct: number | null }[];
  psychiatry_ij: { used: number; capacity: number; pct: number | null; alert: boolean };
  nps: { segment: string; n: number; nps: number; specialist_avg: number | null }[];
  appointments: Record<string, number>;
  receivables: { month: string; clp: number }[];
  payouts_pending_clp: number;
  open_incidents: Record<string, number>;
}

/** Mes actual en Santiago, "YYYY-MM". */
export function santiagoMonth(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit" }).format(now).slice(0, 7);
}

export async function executivePanel(ctx: ExecutiveCtx, month = santiagoMonth()) {
  return withRlsContext(ctx, async (tx) => {
    const kRows = await tx.$queryRaw<{ k: ExecutiveKpis }[]>`
      SELECT platform.executive_kpis(${`${month}-01`}::date, ${ringFencingPsychiatryIJ.monthlyCapacity}::int, ${ringFencingPsychiatryIJ.overflowThresholdPct}::numeric) AS k`;
    const k = kRows[0]!.k;
    // Participación efectiva de la plataforma en el último mes liquidado.
    const [share] = await tx.$queryRaw<{ pct: number | null }[]>`
      SELECT (100.0 * sum(descuento_plataforma_clp) / nullif(sum(total_atenciones_clp), 0))::float AS pct
        FROM clinical_core.monthly_settlements
       WHERE period = (SELECT max(period) FROM clinical_core.monthly_settlements)`;
    const [f29] = await tx.$queryRaw<{ total: bigint | null }[]>`
      SELECT sum(total_to_pay_clp) AS total FROM billing.f29_drafts
       WHERE period = (date_trunc('month', ${`${month}-01`}::date) - interval '1 month')::date`;
    const platformSharePct = share?.pct ?? 100 - specialistCompensation.meritLadder[0].sharePct;
    const cashflow = projectCashFlow({
      receivables: k.receivables.map((r) => ({ month: r.month, clp: Number(r.clp) })),
      startMonth: month,
      platformSharePct,
      ppmPct: tax.ppmPct,
      idpcPct: tax.idpcProPymePct,
      bheRetentionPctByYear: specialistCompensation.bheRetentionPctByYear,
      pendingF29Clp: Number(f29?.total ?? 0),
      pendingPayoutsClp: Number(k.payouts_pending_clp),
    });
    return { month, kpis: k, patChurnPct: churnPct(k.pat.base, k.pat.churned), platformSharePct, cashflow };
  });
}
