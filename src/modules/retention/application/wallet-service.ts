/**
 * Billetera del especialista: lo que la persona ve en /clinico/billetera.
 * Solo lee (RLS: cada profesional ve sus propias líneas y perfil). Los cambios
 * de nivel o régimen los registra Finanzas.
 */
import { withRlsContext } from "@/lib/db/rls";
import { specialistCompensation as sc } from "@/config/koinonos.config";
import { practitionerFor } from "@/modules/clinical/application/chart-service";
import type { Ctx } from "@/modules/scheduling/application/agenda-service";
import {
  bheRetentionPct, cycleClosurePct, meritProgress, monthsBetween, phantomDistributionEligible, phantomPosition,
  phantomStatusLabel, retentionBonusProgress, shareByLevel, taxComparator, type MeritLevel, type PhantomStatus, type TaxRegime,
} from "../domain/wallet";

const professionKey = (p: string): string => {
  const x = p.toLowerCase();
  if (x.includes("psiquiatr")) return "PSYCHIATRIST";
  if (x.includes("médic") || x.includes("medic") || x.includes("mev")) return "MEV_PHYSICIAN";
  return "PSYCHOLOGIST";
};

export async function walletOverview(ctx: Ctx, now = new Date()) {
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const profile = await tx.specialistFinanceProfile.findUnique({ where: { practitionerId: me.id } });
    const level = (profile?.meritLevel ?? "BASE") as MeritLevel;
    const regime = (profile?.taxRegime ?? "BHE") as TaxRegime;

    const since = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    const lines = await tx.specialistSettlementLine.findMany({
      where: { practitionerId: me.id, period: { gte: since } },
      orderBy: { createdAt: "desc" },
    });
    // Las líneas HELD (cuota PAT fallida o contracargo sin recuperar) no se suman al período:
    // se muestran aparte y entran al mes en que se liberan.
    const held = lines.filter((l) => l.accrualStatus === "HELD");
    const byMonth = new Map<string, { period: string; sessions: number; noShows: number; gross: number; retention: number; net: number }>();
    for (const l of lines) {
      if (l.accrualStatus === "HELD") continue;
      const k = l.period.toISOString().slice(0, 7);
      const m = byMonth.get(k) ?? { period: k, sessions: 0, noShows: 0, gross: 0, retention: 0, net: 0 };
      m.sessions += l.isNoShow ? 0 : 1;
      m.noShows += l.isNoShow ? 1 : 0;
      m.gross += l.grossFeeClp;
      m.retention += l.retentionClp;
      m.net += l.netPayableClp;
      byMonth.set(k, m);
    }
    const months = [...byMonth.values()].sort((a, b) => b.period.localeCompare(a.period));
    const current = months.find((m) => m.period === now.toISOString().slice(0, 7)) ?? { period: now.toISOString().slice(0, 7), sessions: 0, noShows: 0, gross: 0, retention: 0, net: 0 };

    // Cierre de ciclos: planes que lideró y ya terminaron; cerrados = todas sus sesiones ejecutadas.
    const led = await tx.careTeamMember.findMany({ where: { practitionerId: me.id, isLead: true }, select: { patientId: true } });
    const plans = led.length
      ? await tx.carePlan.findMany({
          where: { patientId: { in: led.map((l) => l.patientId) }, OR: [{ status: "COMPLETED" }, { endsAt: { lt: now } }] },
          select: { sessionsTotal: true, sessionsUsed: true },
        })
      : [];
    const sum = (j: unknown) => Object.values((j ?? {}) as Record<string, number>).reduce((a, b) => a + Number(b || 0), 0);
    const closed = plans.filter((p) => sum(p.sessionsUsed) >= sum(p.sessionsTotal) && sum(p.sessionsTotal) > 0).length;
    const closure = cycleClosurePct(closed, plans.length);
    const monthsActive = monthsBetween(me.joinedAt, now);
    const grant = await tx.phantomEquityGrant.findUnique({ where: { practitionerId: me.id } });
    const ratingRows = await tx.$queryRaw<{ ratings: number; specialist_avg: string | null; platform_avg: string | null }[]>`
      SELECT * FROM clinical_core.my_rating_summary(${now.getFullYear()}::int)`;
    const rating = ratingRows[0];

    return {
      // Pilar 1
      merit: {
        level,
        sharePct: shareByLevel[level],
        ladder: sc.meritLadder,
        monthsActive,
        cycleClosurePct: closure,
        progress: meritProgress({ level, monthsActive, cycleClosurePct: closure }),
      },
      // Pilar 2
      tax: {
        regime,
        retentionPct: regime === "PROFESSIONAL_SOCIETY" ? sc.professionalSocietyRetentionPct : bheRetentionPct(now.getFullYear()),
        nextYearBhePct: bheRetentionPct(now.getFullYear() + 1),
        comparator: taxComparator(current.gross || months[0]?.gross || 0, now.getFullYear()),
      },
      current,
      months,
      recent: lines.slice(0, 30).map((l) => ({
        id: l.id, appointmentId: l.appointmentId, period: l.period.toISOString().slice(0, 7), baseClp: l.netCollectedClp,
        accrualStatus: l.accrualStatus as "ACCRUED" | "HELD", releasedAt: l.releasedAt,
        sharePct: Number(l.sharePct), gross: l.grossFeeClp, retentionPct: Number(l.retentionPct), retention: l.retentionClp,
        net: l.netPayableClp, isNoShow: l.isNoShow, createdAt: l.createdAt,
      })),
      held: {
        count: held.length,
        grossClp: held.reduce((a, l) => a + l.grossFeeClp, 0),
        netClp: held.reduce((a, l) => a + l.netPayableClp, 0),
      },
      // Pilar 3: calidad según encuestas del año (promedio ≥ 8,5 con ≥ 15 encuestas válidas)
      retentionBonus: retentionBonusProgress({
        monthsContinuous: monthsActive,
        ratingsCount: rating?.ratings ?? 0,
        specialistAvg: rating?.specialist_avg === null || rating?.specialist_avg === undefined ? null : Number(rating.specialist_avg),
        profession: professionKey(me.profession),
      }),
      // Pilar 4
      shield: {
        scholarshipClpPerYear: sc.trainingScholarshipClpPerYear,
        scholarshipUsedClp: profile?.scholarshipUsedClp ?? 0,
        scholarshipLeftClp: Math.max(0, sc.trainingScholarshipClpPerYear - (profile?.scholarshipUsedClp ?? 0)),
        malpracticeSubsidyClpPerYear: sc.malpracticeSubsidyClpPerYear,
      },
      phantom: grant
        ? {
            hasGrant: true as const,
            units: profile?.phantomEquityUnits ?? 0,
            poolPct: sc.phantomEquity.poolPct,
            poolSharePct: Number(grant.poolSharePct),
            vestingMonths: sc.phantomEquity.vestingMonths,
            vestingPctAtMilestones: sc.phantomEquity.vestingPctAtMilestones,
            annexSignedAt: grant.annexSignedAt,
            status: grant.status as PhantomStatus,
            statusLabel: phantomStatusLabel[grant.status as PhantomStatus],
            ...phantomPosition({
              annexSignedAt: grant.annexSignedAt,
              status: grant.status as PhantomStatus,
              statusChangedAt: grant.statusChangedAt,
              poolSharePct: Number(grant.poolSharePct),
              asOf: now,
            }),
            eligibleForCurrentYear: phantomDistributionEligible({
              annexSignedAt: grant.annexSignedAt,
              status: grant.status as PhantomStatus,
              statusChangedAt: grant.statusChangedAt,
              fiscalYear: now.getFullYear(),
            }),
          }
        : {
            hasGrant: false as const,
            poolPct: sc.phantomEquity.poolPct,
            vestingMonths: sc.phantomEquity.vestingMonths,
            vestingPctAtMilestones: sc.phantomEquity.vestingPctAtMilestones,
          },
    };
  });
}
