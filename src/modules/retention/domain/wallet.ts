/**
 * Billetera del especialista (Dossier Especialistas V2, cuatro pilares).
 *
 *  1. Escalera de Mérito: 65 % base → 68 % senior → 70 % líder, sobre el valor
 *     íntegro de la boleta de cada prestación ejecutada y cobrada (incluye
 *     inasistencias < 24 h). La comisión de la pasarela la absorbe Koinonos.
 *  2. Régimen tributario: Boleta de Honorarios con retención (calendario de la
 *     Ley 21.133) o Sociedad de Profesionales sin retención.
 *  3. Bono anual de permanencia (fondo del 6 % del EBITDA).
 *  4. Escudo profesional: beca de formación y subsidio de póliza.
 */
import { plans, specialistCompensation as sc, type PlanCode, type ServiceKind } from "@/config/koinonos.config";

export type MeritLevel = "BASE" | "SENIOR" | "LEADER";
export type TaxRegime = "BHE" | "PROFESSIONAL_SOCIETY";

export const shareByLevel = Object.fromEntries(sc.meritLadder.map((m) => [m.level, m.sharePct])) as Record<MeritLevel, number>;

export function bheRetentionPct(year: number): number {
  const years = Object.keys(sc.bheRetentionPctByYear).map(Number).sort((a, b) => a - b);
  const y = years.filter((x) => x <= year).pop() ?? years[0]!;
  return sc.bheRetentionPctByYear[y]!;
}

/**
 * Valor de la boleta exenta de una sesión (lo que el paciente presenta a su Isapre).
 * Es también la base de honorarios del especialista: valor íntegro de la boleta,
 * sin descontar comisión de pasarela ni IVA (regla aprobada 07-12-2026).
 */
export function boletaForSession(planCode: string, kind: ServiceKind): number {
  const plan = plans[planCode as PlanCode];
  return plan ? ((plan.boletaUnitClp as Partial<Record<ServiceKind, number>>)[kind] ?? 0) : 0;
}

/** Mismo cálculo que billing.record_settlement (la base es la fuente de verdad). */
export function settle(boletaBase: number, level: MeritLevel, regime: TaxRegime, year: number) {
  const sharePct = shareByLevel[level];
  const retentionPct = regime === "PROFESSIONAL_SOCIETY" ? sc.professionalSocietyRetentionPct : bheRetentionPct(year);
  const gross = Math.round((boletaBase * sharePct) / 100);
  const retention = Math.round((gross * retentionPct) / 100);
  return { sharePct, retentionPct, gross, retention, net: gross - retention };
}

/**
 * Comparador BHE vs. Sociedad de Profesionales sobre el bruto del período.
 * La sociedad no tiene retención, pero paga PPM (aprox. informado en el dossier)
 * y costos de contabilidad; el impuesto final depende de la Operación Renta.
 */
export function taxComparator(grossClp: number, year: number) {
  const bhe = bheRetentionPct(year);
  const bheRetention = Math.round((grossClp * bhe) / 100);
  const societyPpm = Math.round((grossClp * sc.professionalSocietyApproxPpmPct) / 100);
  return {
    bhe: { retentionPct: bhe, retentionClp: bheRetention, liquidClp: grossClp - bheRetention },
    society: { retentionPct: sc.professionalSocietyRetentionPct, ppmPct: sc.professionalSocietyApproxPpmPct, ppmClp: societyPpm, liquidClp: grossClp - societyPpm },
    monthlyCashDifferenceClp: bheRetention - societyPpm,
  };
}

/**
 * Siguiente peldaño de la escalera. SENIOR exige haber cumplido los meses
 * base y un cierre de ciclos ≥ 85 % (con ROM revisado a tiempo). LEADER se
 * asigna por liderazgo de un programa Ola 1, no por métricas: se informa.
 */
export function meritProgress(input: { level: MeritLevel; monthsActive: number; cycleClosurePct: number | null }) {
  if (input.level === "LEADER") return { next: null, eligible: false, missing: [] as string[] };
  if (input.level === "SENIOR") {
    return { next: "LEADER" as const, eligible: false, missing: ["Liderar un programa Ola 1 (CRAFT, Retorno al Trabajo, Crisis y Duelo) o ateneos de supervisión"] };
  }
  const missing: string[] = [];
  if (input.monthsActive < sc.baseLevelMonths) missing.push(`Completar ${sc.baseLevelMonths} meses (llevas ${input.monthsActive})`);
  if (input.cycleClosurePct === null || input.cycleClosurePct < sc.seniorCycleClosureMinPct) {
    missing.push(`Cierre de ciclos de al menos ${sc.seniorCycleClosureMinPct} % (actual: ${input.cycleClosurePct === null ? "sin datos" : `${input.cycleClosurePct} %`})`);
  }
  return { next: "SENIOR" as const, eligible: missing.length === 0, missing };
}

/**
 * Cierre de ciclos: planes terminados con todas sus sesiones ejecutadas sobre
 * planes que el profesional lideró y ya vencieron o se completaron.
 */
export function cycleClosurePct(closed: number, finished: number): number | null {
  if (finished === 0) return null;
  return Math.round((closed / finished) * 1000) / 10;
}

/**
 * Bono de permanencia (regla aprobada): requisito de tiempo continuo y de calidad.
 * Calidad = promedio de score_specialist_0_10 ≥ 8,5 con al menos 15 encuestas
 * válidas en el año calendario. El monto lo fija el directorio con el EBITDA.
 */
export function retentionBonusProgress(input: {
  monthsContinuous: number;
  ratingsCount: number;
  specialistAvg: number | null;
  profession: string;
}) {
  const b = sc.retentionBonus;
  const amounts = b.amountClpByProfession as Record<string, number>;
  const enoughRatings = input.ratingsCount >= b.minValidRatingsPerYear;
  const avgOk = input.specialistAvg !== null && input.specialistAvg >= b.minSpecialistScoreAvg;
  const monthsOk = input.monthsContinuous >= b.minContinuousMonths;
  return {
    monthsContinuous: input.monthsContinuous,
    monthsRequired: b.minContinuousMonths,
    monthsPct: Math.min(100, Math.round((input.monthsContinuous / b.minContinuousMonths) * 100)),
    ratingsCount: input.ratingsCount,
    ratingsRequired: b.minValidRatingsPerYear,
    specialistAvg: input.specialistAvg,
    minSpecialistAvg: b.minSpecialistScoreAvg,
    qualityOk: enoughRatings && avgOk,
    eligible: monthsOk && enoughRatings && avgOk,
    referenceAmountClp: amounts[input.profession] ?? null,
    poolPctOfEbitda: b.ebitdaPct,
  };
}

/**
 * Vesting de Phantom Equity (regla aprobada): cliff estricto, 0 % antes del mes 24,
 * 50 % en el mes 24 y 100 % en el mes 36, contados desde la firma del Anexo.
 */
export function phantomVestingPct(monthsSinceAnnex: number): number {
  const [first, second] = sc.phantomEquity.vestingMonths;
  const [atFirst, atSecond] = sc.phantomEquity.vestingPctAtMilestones;
  if (monthsSinceAnnex >= second) return atSecond;
  if (monthsSinceAnnex >= first) return atFirst;
  return 0;
}

export type PhantomStatus = "ACTIVE" | "GOOD_LEAVER" | "BAD_LEAVER";
export type BadLeaverReason = (typeof sc.phantomEquity.badLeaverReasons)[number];

export const phantomStatusLabel: Record<PhantomStatus, string> = {
  ACTIVE: "Activo",
  GOOD_LEAVER: "Egreso regular",
  BAD_LEAVER: "Egreso por causal (bad leaver)",
};

export const badLeaverReasonLabel: Record<BadLeaverReason, string> = {
  FALTA_ETICA_GRAVE: "Falta ética grave",
  INFRACCION_LEY_20584: "Infracción a la Ley 20.584",
  DESVIO_PACIENTES: "Desvío de pacientes",
};

/** Cierre del ejercicio (31 de diciembre) del año fiscal indicado, en hora local. */
export function fiscalYearClose(year: number): Date {
  return new Date(year, sc.phantomEquity.fiscalYearCloseMonth - 1, 31, 23, 59, 59);
}

/**
 * Situación de la participación virtual a una fecha:
 *  - vestedPct: porcentaje consolidado según el cliff (desde la firma del Anexo).
 *  - Para cobrar la distribución de un año hay que estar ACTIVE al cierre de ese ejercicio.
 *  - BAD_LEAVER pierde todo pago futuro no devengado (vestedPct efectivo 0 y sin distribuciones).
 *  - GOOD_LEAVER conserva lo consolidado a la fecha de egreso, pero no cobra distribuciones
 *    de ejercicios que cierran después del egreso.
 */
export function phantomPosition(input: {
  annexSignedAt: Date;
  status: PhantomStatus;
  statusChangedAt: Date | null;
  poolSharePct: number;
  asOf: Date;
}) {
  const end = input.status === "ACTIVE" || !input.statusChangedAt ? input.asOf : input.statusChangedAt;
  const months = monthsBetween(input.annexSignedAt, end);
  const vested = input.status === "BAD_LEAVER" ? 0 : phantomVestingPct(months);
  const [first, second] = sc.phantomEquity.vestingMonths;
  const nextMilestoneMonths = input.status !== "ACTIVE" ? null : months < first ? first : months < second ? second : null;
  return {
    monthsSinceAnnex: months,
    vestedPct: vested,
    vestedPoolPct: Math.round(input.poolSharePct * vested) / 100,
    nextMilestoneMonths,
    forfeited: input.status === "BAD_LEAVER",
  };
}

/** ¿Cobra la distribución del ejercicio `fiscalYear`? Activo al cierre y con vesting > 0 a esa fecha. */
export function phantomDistributionEligible(input: {
  annexSignedAt: Date;
  status: PhantomStatus;
  statusChangedAt: Date | null;
  fiscalYear: number;
}): boolean {
  const close = fiscalYearClose(input.fiscalYear);
  if (input.annexSignedAt > close) return false;
  const activeAtClose = input.status === "ACTIVE" || (input.statusChangedAt !== null && input.statusChangedAt > close);
  if (!activeAtClose) return false;
  return phantomVestingPct(monthsBetween(input.annexSignedAt, close)) > 0;
}

export function monthsBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth()) - (to.getDate() < from.getDate() ? 1 : 0));
}
