/**
 * Motor de tamizaje determinista v2.
 *
 * Función pura: mismas respuestas, mismo resultado; sin red, sin base de
 * datos, sin azar. Dos rutas según la pregunta de inicio (q1):
 *
 *  Adultos y parejas (19 preguntas base, hasta 23 con condicionales)
 *   B   Bloqueo vital: ASQ pregunta 5 (agudeza), percepciones inusuales o
 *       abstinencia. Corta la evaluación y bloquea el pago.
 *   B1  ASQ 1–4 con algún sí: revisión de seguridad por un profesional antes
 *       de agendar (se bloquea el pago en línea, no se corta la evaluación).
 *   B2  Violencia física o sexual, o medida cautelar: ruta protegida sin S4;
 *       con un NNA involucrado, alerta interna Art. 175.
 *   C   PHQ-4 (bandas de Kroenke et al., 2009) + ítem funcional del PHQ-9
 *       + fármacos → semáforo y planes.
 *   D   AUDIT-C ≥ 4 o pérdida de control de una conducta → Programa
 *       Libertad (S6) primero; drogas en el último año → conversación.
 *   E   TEA / TDAH / aprendizaje → S5; sueño y salud física → ruta MEV.
 *
 *  Niños, niñas y adolescentes (parte del cuidador + parte propia desde 10 años)
 *   B   ASQ del adolescente pregunta 5 → bloqueo vital.
 *   B1  ASQ 1–4 o autolesión informada por el cuidador → revisión de seguridad.
 *   B2  Violencia hacia el NNA → alerta Art. 175 y ruta protegida.
 *   C   PSC-17 del cuidador y PSC-17-Y del adolescente → semáforo.
 *   D   CRAFFT 2.1 ≥ 2 → Programa Libertad o evaluación psiquiátrica.
 *   E   Evaluación TEA / TDAH → S5.
 *
 * La pantalla "Dos Caminos" siempre incluye la Puerta D0, salvo bloqueo.
 */
import { z } from "zod";
import { plans, triage as cfg, type PlanCode } from "@/config/koinonos.config";
import { TRIAGE_ENGINE_VERSION } from "./questions";

/* -------------------------------------------------------------------------- */
/* Entrada                                                                     */
/* -------------------------------------------------------------------------- */

const score02 = z.number().int().min(0).max(2);
const score03 = z.number().int().min(0).max(3);
const score04 = z.number().int().min(0).max(4);
const days = z.number().int().min(0).max(366);

const schoolCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{4,20}$/, "Código no válido")
  .optional()
  .or(z.literal("").transform(() => undefined));

const Psychometry = z.enum(["NONE", "TEA", "TDAH", "LEARNING", "OTHER"]);
const Medication = z.enum(["NONE", "PAST", "CURRENT"]);
const YesNoUnknown = z.enum(["YES", "NO", "UNKNOWN"]);
const Violence = z.enum(["YES", "NO", "DECLINE"]);

/** ASQ: 4 preguntas + pregunta de agudeza (obligatoria si hubo algún sí). */
export const AsqAnswers = z
  .object({
    wishDead: z.boolean(),
    betterOffDead: z.boolean(),
    thoughtsLastWeek: z.boolean(),
    pastAttempt: z.boolean(),
    acuteNow: z.boolean().optional(),
  })
  .refine((a) => !asqAnyYes(a) || a.acuteNow !== undefined, { message: "Falta la pregunta de agudeza del ASQ", path: ["acuteNow"] });
export type AsqAnswers = z.infer<typeof AsqAnswers>;

export const AdultAnswers = z
  .object({
    q1: z.enum(["ADULT", "COUPLE_FAMILY"]),
    q2: schoolCode,
    phq4: z.tuple([score03, score03, score03, score03]),
    functional: score03.optional(),
    asq: AsqAnswers,
    psychosis: z.boolean(),
    withdrawal: z.boolean(),
    violence: Violence,
    protectiveOrder: YesNoUnknown,
    violenceInvolvesMinor: z.boolean().default(false),
    audit: z.object({ frequency: score04, quantity: score04.optional(), binge: score04.optional() }),
    drugs: z.enum(["NONE", "ANY"]),
    compulsive: z.array(z.enum(["GAMBLING", "VIDEOGAMES", "PORNOGRAPHY", "BINGE_EATING"])).max(4),
    sleepMetabolic: score03,
    medication: Medication,
    psychometry: Psychometry,
  })
  .refine((a) => a.phq4.every((x) => x === 0) || a.functional !== undefined, {
    message: "Falta la pregunta de cuánto te afecta",
    path: ["functional"],
  })
  .refine((a) => a.audit.frequency === 0 || (a.audit.quantity !== undefined && a.audit.binge !== undefined), {
    message: "Faltan las preguntas 2 y 3 del AUDIT-C",
    path: ["audit"],
  });
export type AdultAnswers = z.infer<typeof AdultAnswers>;

export const CrafftAnswers = z.object({
  alcoholDays: days,
  cannabisDays: days,
  otherDays: days,
  car: z.boolean(),
  relax: z.boolean().optional(),
  alone: z.boolean().optional(),
  forget: z.boolean().optional(),
  friends: z.boolean().optional(),
  trouble: z.boolean().optional(),
});
export type CrafftAnswers = z.infer<typeof CrafftAnswers>;

export const YouthAnswers = z.object({
  assent: z.literal(true),
  asq: AsqAnswers,
  psc17y: z.array(score02).length(17).optional(),
  crafft: CrafftAnswers.optional(),
});

export const MinorAnswers = z
  .object({
    q1: z.literal("MINOR_UNDER_18"),
    q2: schoolCode,
    age: z.number().int().min(0).max(17),
    psc17: z.array(score02).length(17).optional(),
    pscImpact: score03.optional(),
    selfHarmReport: YesNoUnknown,
    violence: Violence,
    bullying: YesNoUnknown,
    psychometry: Psychometry,
    medication: Medication,
    sleep: score02,
    wantsDirectChildPsychiatry: z.boolean().default(false),
    /** Parte propia del NNA (desde 10 años, con asentimiento). Ausente si no quiso o no pudo responder. */
    youth: YouthAnswers.optional(),
  })
  .refine((a) => a.age < cfg.psc17.minAge || a.psc17 !== undefined, { message: "Falta el PSC-17", path: ["psc17"] })
  .refine((a) => a.age >= cfg.youth.asqMinAge || a.youth === undefined, { message: "La parte propia es desde los 10 años", path: ["youth"] });
export type MinorAnswers = z.infer<typeof MinorAnswers>;

export const TriageAnswers = z.union([AdultAnswers, MinorAnswers]);
export type TriageAnswers = z.infer<typeof TriageAnswers>;
export type TriageAnswersInput = z.input<typeof TriageAnswers>;

export const Insurance = z.enum(["FONASA", "ISAPRE", "NONE", "OTHER"]);
export type Insurance = z.infer<typeof Insurance>;

export const EntryChannel = z.enum(["LIBRE", "CONVENIO_UNION", "COLEGIO_ADVENTISTA", "QR_WEBINAR", "CONVENIO_INSTITUCION"]);
export type EntryChannel = z.infer<typeof EntryChannel>;

export const TriageInput = z.object({
  answers: TriageAnswers,
  insurance: Insurance,
  entryChannel: EntryChannel.default("LIBRE"),
  /** Enlace de convenio /c/<slug>: la institución se valida en el servidor. */
  institution: z.string().regex(/^[a-z0-9-]{3,60}$/).optional(),
});
export type TriageInput = z.input<typeof TriageInput>;

export const isMinorAnswers = (a: TriageAnswers): a is MinorAnswers => a.q1 === "MINOR_UNDER_18";

/** true si el triaje involucra a un NNA (para el incidente y la alerta Art. 175). */
export function involvesMinor(a: TriageAnswers): boolean {
  return isMinorAnswers(a) || a.violenceInvolvesMinor;
}

/* -------------------------------------------------------------------------- */
/* Salida                                                                      */
/* -------------------------------------------------------------------------- */

export type TriageOutcome = "VITAL_BLOCK" | "SAFETY_REVIEW" | "VIF_PROTECTED_ROUTE" | "ADDICTION_S6" | "PSYCHOMETRY_S5" | "STANDARD";
export type WellbeingLight = "GREEN" | "YELLOW" | "ORANGE" | "RED";
export type Phq4Band = "normal" | "mild" | "moderate" | "severe";
export type AsqResult = "NEGATIVE" | "NON_ACUTE" | "ACUTE";
export type IncidentKind =
  | "SUICIDE_RISK_ACTIVE_PLAN"
  | "SUICIDE_RISK_NON_ACUTE"
  | "ACUTE_PSYCHOSIS"
  | "SEVERE_WITHDRAWAL"
  | "VIF_ACTIVE"
  | "CHILD_PROTECTION_ART175";

export type MessageCode =
  | "VITAL_CONTAINMENT"
  | "SAFETY_REVIEW"
  | "VIF_PROTECTED_ROUTE"
  | "ART175_INTERNAL_ALERT"
  | "ADDICTION_PROGRAM"
  | "ALCOHOL_RISK"
  | "YOUTH_SUBSTANCE_HIGH"
  | "PSYCHOMETRY_FIRST"
  | "CHILD_PSYCHIATRY_EDUCATIONAL"
  | "CHILD_EVALUATION"
  | "UNDER_FOUR"
  | "YOUTH_PART_PENDING"
  | "BULLYING_SUPPORT"
  | "MEV_FOCUS"
  | "MEDICATION_PSYCHIATRY"
  | "SUBSTANCE_MILD_WATCH"
  | "SCHOOL_REFERRAL";

export interface PscScore {
  internalizing: number;
  attention: number;
  externalizing: number;
  total: number;
  /** Subescalas (y total) sobre el punto de corte. */
  positive: ("internalizing" | "attention" | "externalizing" | "total")[];
}

export interface TriageScores {
  route: "ADULT" | "MINOR";
  phq4?: number;
  gad2?: number;
  phq2?: number;
  functional?: number;
  asq?: AsqResult;
  auditC?: number;
  psc17?: PscScore;
  psc17y?: PscScore;
  crafft?: number;
  childAge?: number;
}

export interface TriageResult {
  engineVersion: string;
  outcome: TriageOutcome;
  light: WellbeingLight;
  /** PHQ-4 total (adultos); null en la ruta infantojuvenil. */
  phq4Score: number | null;
  phq4Band: Phq4Band | null;
  /** GAD-2 (ítems 1–2) y PHQ-2 (ítems 3–4), 0–6 cada uno; null en NNA. */
  anxietyScore: number | null;
  depressionScore: number | null;
  scores: TriageScores;
  checkoutBlocked: boolean;
  incidents: IncidentKind[];
  /** Planes en orden de recomendación (el primero es el sugerido). */
  recommendedPlans: PlanCode[];
  blockedPlans: PlanCode[];
  paths: {
    d0: PlanCode | null;
    fonasa: PlanCode[];
    isapre: PlanCode[];
    highlighted: "fonasa" | "isapre" | "both";
  };
  messages: MessageCode[];
  /** Reglas que se activaron, en orden de evaluación (trazabilidad para auditoría). */
  firedRules: string[];
  emergencyLines: { label: string; dial: string }[];
}

/* -------------------------------------------------------------------------- */
/* Puntajes                                                                    */
/* -------------------------------------------------------------------------- */

const lightOrder: WellbeingLight[] = ["GREEN", "YELLOW", "ORANGE", "RED"];
const raise = (l: WellbeingLight, min: WellbeingLight): WellbeingLight =>
  lightOrder[Math.max(lightOrder.indexOf(l), lightOrder.indexOf(min))]!;
const bump = (l: WellbeingLight): WellbeingLight => lightOrder[Math.min(lightOrder.indexOf(l) + 1, 3)]!;

export function phq4Band(score: number): Phq4Band {
  const b = cfg.phq4.bands;
  if (score <= b.normal[1]) return "normal";
  if (score <= b.mild[1]) return "mild";
  if (score <= b.moderate[1]) return "moderate";
  return "severe";
}
const bandLight: Record<Phq4Band, WellbeingLight> = { normal: "GREEN", mild: "YELLOW", moderate: "ORANGE", severe: "RED" };

function asqAnyYes(a: { wishDead: boolean; betterOffDead: boolean; thoughtsLastWeek: boolean; pastAttempt: boolean }): boolean {
  return a.wishDead || a.betterOffDead || a.thoughtsLastWeek || a.pastAttempt;
}

/** ASQ: un sí en 1–4 = positivo no agudo; sí en la 5 = positivo agudo. */
export function scoreAsq(a: AsqAnswers): AsqResult {
  if (!asqAnyYes(a)) return "NEGATIVE";
  return a.acuteNow ? "ACUTE" : "NON_ACUTE";
}

/** AUDIT-C: suma de las 3 preguntas (0–12); 2 y 3 valen 0 si nunca bebe. */
export function scoreAuditC(a: AdultAnswers["audit"]): number {
  return a.frequency === 0 ? 0 : a.frequency + (a.quantity ?? 0) + (a.binge ?? 0);
}

/** PSC-17 / PSC-17-Y: subescalas I (1–5), A (6–10), E (11–17) y total. */
export function scorePsc17(items: readonly number[], cut: { internalizing: number; attention: number; externalizing: number; total: number }): PscScore {
  const sum = (from: number, to: number) => items.slice(from, to).reduce((x, y) => x + y, 0);
  const s = { internalizing: sum(0, 5), attention: sum(5, 10), externalizing: sum(10, 17) };
  const total = s.internalizing + s.attention + s.externalizing;
  const positive: PscScore["positive"] = [];
  if (s.internalizing >= cut.internalizing) positive.push("internalizing");
  if (s.attention >= cut.attention) positive.push("attention");
  if (s.externalizing >= cut.externalizing) positive.push("externalizing");
  if (total >= cut.total) positive.push("total");
  return { ...s, total, positive };
}

/** Semáforo propuesto para PSC: sin positivos verde; total o 1 subescala amarillo; 2 naranjo; 3 rojo. */
export function pscLight(p: PscScore): WellbeingLight {
  const subs = p.positive.filter((x) => x !== "total").length;
  if (subs >= 3) return "RED";
  if (subs === 2) return "ORANGE";
  if (subs === 1 || p.positive.includes("total")) return "YELLOW";
  return "GREEN";
}

/** CRAFFT 2.1: suma de los 6 sí de la parte B. Sin consumo (parte A en 0) solo cuenta CAR. */
export function scoreCrafft(c: CrafftAnswers): number {
  const used = c.alcoholDays + c.cannabisDays + c.otherDays > 0;
  const b = used ? [c.car, c.relax, c.alone, c.forget, c.friends, c.trouble] : [c.car];
  return b.filter(Boolean).length;
}

/* -------------------------------------------------------------------------- */
/* Motor                                                                       */
/* -------------------------------------------------------------------------- */

const ALL_PAID: PlanCode[] = ["D1", "D2", "FONASA", "S1", "S2", "S3", "S4", "S5", "S6"];

interface Acc {
  fired: string[];
  messages: MessageCode[];
  incidents: IncidentKind[];
  blocked: Set<PlanCode>;
  score: Map<PlanCode, number>;
  outcome: TriageOutcome;
  light: WellbeingLight;
  safetyReview: boolean;
}

const prefer = (acc: Acc, plan: PlanCode, weight: number) => acc.score.set(plan, (acc.score.get(plan) ?? 0) + weight);

export function evaluateTriage(rawInput: TriageInput): TriageResult {
  const { answers: a, insurance } = TriageInput.parse(rawInput);
  const acc: Acc = {
    fired: [`A:consultant=${a.q1}`],
    messages: [],
    incidents: [],
    blocked: new Set(),
    score: new Map(),
    outcome: "STANDARD",
    light: "GREEN",
    safetyReview: false,
  };
  if (a.q2) {
    acc.fired.push("A:school_referral_code");
    acc.messages.push("SCHOOL_REFERRAL");
  }
  const scores: TriageScores = { route: isMinorAnswers(a) ? "MINOR" : "ADULT" };

  // Puntajes que se informan aun con bloqueo vital.
  let phq4: number | null = null;
  let gad2: number | null = null;
  let phq2: number | null = null;
  if (!isMinorAnswers(a)) {
    gad2 = a.phq4[0] + a.phq4[1];
    phq2 = a.phq4[2] + a.phq4[3];
    phq4 = gad2 + phq2;
    Object.assign(scores, { phq4, gad2, phq2, functional: a.functional, asq: scoreAsq(a.asq) });
  } else {
    scores.childAge = a.age;
    if (a.youth) scores.asq = scoreAsq(a.youth.asq);
  }

  // ---- Bloque B: bloqueo vital (cortocircuito) -----------------------------
  const vital: IncidentKind[] = [];
  if (scores.asq === "ACUTE") vital.push("SUICIDE_RISK_ACTIVE_PLAN");
  if (!isMinorAnswers(a)) {
    if (a.psychosis) vital.push("ACUTE_PSYCHOSIS");
    if (a.withdrawal) vital.push("SEVERE_WITHDRAWAL");
  }
  if (vital.length > 0) {
    acc.fired.push(...vital.map((i) => `B:${i}`));
    return {
      engineVersion: TRIAGE_ENGINE_VERSION,
      outcome: "VITAL_BLOCK",
      light: "RED",
      phq4Score: phq4,
      phq4Band: phq4 === null ? null : phq4Band(phq4),
      anxietyScore: gad2,
      depressionScore: phq2,
      scores,
      checkoutBlocked: true,
      incidents: vital,
      recommendedPlans: [],
      blockedPlans: ["D0", ...ALL_PAID],
      paths: { d0: null, fonasa: [], isapre: [], highlighted: highlight(insurance) },
      messages: ["VITAL_CONTAINMENT"],
      firedRules: acc.fired,
      emergencyLines: [...cfg.emergencyLines],
    };
  }

  // ---- Bloque B1: revisión de seguridad (no corta la evaluación) -----------
  if (scores.asq === "NON_ACUTE") {
    acc.safetyReview = true;
    acc.fired.push("B1:asq_positive_non_acute");
  }
  if (isMinorAnswers(a) && a.selfHarmReport === "YES") {
    acc.safetyReview = true;
    acc.fired.push("B1:caregiver_reports_self_harm");
  }
  if (acc.safetyReview) {
    acc.incidents.push("SUICIDE_RISK_NON_ACUTE");
    acc.messages.push("SAFETY_REVIEW");
    acc.light = raise(acc.light, "ORANGE");
  }

  if (isMinorAnswers(a)) evaluateMinor(a, acc, scores);
  else evaluateAdult(a, acc, scores);

  if (acc.safetyReview) acc.outcome = "SAFETY_REVIEW";

  const recommendedPlans = [...acc.score.entries()]
    .filter(([p, s]) => s > 0 && !acc.blocked.has(p))
    .sort((x, y) => y[1] - x[1] || ALL_PAID.indexOf(x[0]) - ALL_PAID.indexOf(y[0]))
    .map(([p]) => p);
  const isapre = ALL_PAID.filter((p) => p !== "FONASA" && !acc.blocked.has(p)).sort(
    (x, y) => rank(recommendedPlans, x) - rank(recommendedPlans, y),
  );
  const fonasa: PlanCode[] = acc.blocked.has("FONASA") ? [] : ["FONASA"];

  return {
    engineVersion: TRIAGE_ENGINE_VERSION,
    outcome: acc.outcome,
    light: acc.light,
    phq4Score: phq4,
    phq4Band: phq4 === null ? null : phq4Band(phq4),
    anxietyScore: gad2,
    depressionScore: phq2,
    scores,
    // Revisión de seguridad: un profesional conversa antes de que se agende o se pague.
    checkoutBlocked: acc.safetyReview,
    incidents: acc.incidents,
    recommendedPlans,
    blockedPlans: ALL_PAID.filter((p) => acc.blocked.has(p)),
    paths: { d0: "D0", fonasa, isapre, highlighted: highlight(insurance) },
    messages: acc.messages,
    firedRules: acc.fired,
    emergencyLines: acc.safetyReview ? [...cfg.emergencyLines] : [],
  };
}

function protectedRoute(acc: Acc, minor: boolean, rule: string) {
  if (acc.outcome === "STANDARD") acc.outcome = "VIF_PROTECTED_ROUTE";
  acc.incidents.push("VIF_ACTIVE");
  for (const p of cfg.rules.vifBlockedPlans) acc.blocked.add(p);
  prefer(acc, "S2", 50);
  prefer(acc, "D2", 45);
  acc.messages.push("VIF_PROTECTED_ROUTE");
  acc.fired.push(rule);
  if (minor) {
    acc.incidents.push("CHILD_PROTECTION_ART175");
    acc.messages.push("ART175_INTERNAL_ALERT");
    acc.fired.push("B2:art175_minor_involved");
  }
  acc.light = raise(acc.light, "ORANGE");
}

function severityPlans(acc: Acc) {
  const severity = lightOrder.indexOf(acc.light);
  if (severity >= 2) {
    prefer(acc, "S2", 30);
    prefer(acc, "S1", 28);
    prefer(acc, "D2", 20);
  } else if (severity === 1) {
    prefer(acc, "S1", 18);
    prefer(acc, "D1", 16);
    prefer(acc, "S3", 14);
  } else {
    prefer(acc, "D1", 12);
    prefer(acc, "S3", 10);
  }
}

function medicationAndPsychometry(acc: Acc, medication: AdultAnswers["medication"], psychometry: AdultAnswers["psychometry"], addiction: boolean) {
  if (medication === "CURRENT") {
    prefer(acc, "D2", 15);
    prefer(acc, "S2", 10);
    prefer(acc, "S1", 8);
    acc.messages.push("MEDICATION_PSYCHIATRY");
    acc.fired.push("C:current_medication_psychiatry");
  }
  if (psychometry !== "NONE") {
    if (acc.outcome === "STANDARD") acc.outcome = "PSYCHOMETRY_S5";
    prefer(acc, cfg.rules.psychometryPlan, addiction ? 0 : 500);
    acc.messages.push("PSYCHOMETRY_FIRST");
    acc.fired.push(`E:psychometry_${psychometry}_S5`);
  }
}

function evaluateAdult(a: AdultAnswers, acc: Acc, scores: TriageScores) {
  // ---- B2: violencia o medida cautelar -------------------------------------
  if (a.violence === "YES" || a.protectiveOrder === "YES") {
    protectedRoute(acc, a.violenceInvolvesMinor, a.violence === "YES" ? "B2:violence_blocks_S4" : "B2:protective_order_blocks_S4");
  } else {
    if (a.violence === "DECLINE") acc.fired.push("B2:violence_declined");
    if (a.q1 === "COUPLE_FAMILY") {
      prefer(acc, "S4", 40);
      acc.fired.push("A:couple_route_S4");
    }
  }

  // ---- C: PHQ-4, funcionamiento, fármacos ----------------------------------
  const band = phq4Band(scores.phq4!);
  acc.light = raise(acc.light, bandLight[band]);
  acc.fired.push(`C:phq4=${scores.phq4}:${band}`);
  if ((scores.gad2 ?? 0) >= cfg.phq4.subscalePositive) acc.fired.push("C:gad2_positive");
  if ((scores.phq2 ?? 0) >= cfg.phq4.subscalePositive) acc.fired.push("C:phq2_positive");
  if ((a.functional ?? 0) >= 2) {
    acc.light = bump(acc.light);
    acc.fired.push("C:functional_impact_raises_light");
  }
  severityPlans(acc);

  // ---- D: alcohol, drogas y conductas --------------------------------------
  const audit = scoreAuditC(a.audit);
  scores.auditC = audit;
  const auditPositive = audit >= cfg.auditC.positive;
  const addiction = auditPositive || a.compulsive.length > 0;
  if (addiction) {
    if (acc.outcome === "STANDARD") acc.outcome = "ADDICTION_S6";
    prefer(acc, cfg.rules.addictionPlan, 1000);
    acc.messages.push(auditPositive ? "ALCOHOL_RISK" : "ADDICTION_PROGRAM");
    if (auditPositive && a.compulsive.length > 0) acc.messages.push("ADDICTION_PROGRAM");
    if (auditPositive) acc.fired.push(`D:audit_c=${audit}_positive_S6`);
    if (a.compulsive.length > 0) acc.fired.push(`D:compulsive_${a.compulsive.join("+")}_S6`);
  }
  if (a.drugs === "ANY") {
    acc.messages.push("SUBSTANCE_MILD_WATCH");
    acc.fired.push("D:drug_use_last_year");
  }

  // ---- E: tratamientos, evaluación, sueño y salud física -------------------
  medicationAndPsychometry(acc, a.medication, a.psychometry, addiction);
  if (a.sleepMetabolic >= 2) {
    prefer(acc, "S3", 25);
    prefer(acc, "D1", 20);
    acc.messages.push("MEV_FOCUS");
    acc.fired.push("E:metabolic_sleep_mev_route");
  }
}

function evaluateMinor(a: MinorAnswers, acc: Acc, scores: TriageScores) {
  // ---- B2: violencia hacia el NNA ------------------------------------------
  if (a.violence === "YES") protectedRoute(acc, true, "B2:child_violence");
  else if (a.violence === "DECLINE") acc.fired.push("B2:child_violence_declined");

  // ---- C: PSC-17 (cuidador) y PSC-17-Y (adolescente) -----------------------
  if (a.psc17) {
    const p = scorePsc17(a.psc17, cfg.psc17);
    scores.psc17 = p;
    acc.light = raise(acc.light, pscLight(p));
    acc.fired.push(`C:psc17=${p.total}:${p.positive.join("+") || "negative"}`);
    if ((a.pscImpact ?? 0) >= 2 && p.total > 0) {
      acc.light = bump(acc.light);
      acc.fired.push("C:psc_impact_raises_light");
    }
    if (p.positive.length > 0) acc.messages.push("CHILD_EVALUATION");
  } else {
    acc.messages.push("UNDER_FOUR");
    acc.fired.push("C:under_four_no_psc");
  }
  if (a.youth?.psc17y) {
    const p = scorePsc17(a.youth.psc17y, cfg.psc17y);
    scores.psc17y = p;
    acc.light = raise(acc.light, pscLight(p));
    acc.fired.push(`C:psc17y=${p.total}:${p.positive.join("+") || "negative"}`);
    if (p.positive.length > 0 && !acc.messages.includes("CHILD_EVALUATION")) acc.messages.push("CHILD_EVALUATION");
  }
  if (a.age >= cfg.youth.asqMinAge && !a.youth) {
    acc.messages.push("YOUTH_PART_PENDING");
    acc.fired.push("B1:youth_asq_pending");
  }
  if (a.bullying === "YES") {
    acc.messages.push("BULLYING_SUPPORT");
    acc.fired.push("C:bullying_reported");
  }
  severityPlans(acc);

  // ---- D: CRAFFT 2.1 -------------------------------------------------------
  let addiction = false;
  if (a.youth?.crafft) {
    const c = scoreCrafft(a.youth.crafft);
    scores.crafft = c;
    acc.fired.push(`D:crafft=${c}`);
    if (c >= cfg.crafft.high) {
      addiction = true;
      if (acc.outcome === "STANDARD") acc.outcome = "ADDICTION_S6";
      prefer(acc, cfg.rules.addictionPlan, 1000);
      prefer(acc, "D2", 60);
      acc.messages.push("YOUTH_SUBSTANCE_HIGH");
      acc.light = raise(acc.light, "ORANGE");
    } else if (c >= cfg.crafft.medium) {
      acc.messages.push("SUBSTANCE_MILD_WATCH");
    }
  }

  // ---- E: evaluación, fármacos, sueño --------------------------------------
  medicationAndPsychometry(acc, a.medication, a.psychometry, addiction);
  if (a.wantsDirectChildPsychiatry) {
    prefer(acc, cfg.rules.psychometryPlan, addiction ? 0 : 500);
    acc.messages.push("CHILD_PSYCHIATRY_EDUCATIONAL");
    acc.fired.push("E:child_psychiatry_via_psychodiagnosis");
    if (acc.outcome === "STANDARD") acc.outcome = "PSYCHOMETRY_S5";
  }
  if (a.sleep >= 2) acc.fired.push("E:child_sleep_poor");
}

function rank(list: PlanCode[], p: PlanCode): number {
  const i = list.indexOf(p);
  return i < 0 ? 100 + ALL_PAID.indexOf(p) : i;
}

function highlight(insurance: Insurance): "fonasa" | "isapre" | "both" {
  if (insurance === "FONASA") return "fonasa";
  if (insurance === "ISAPRE") return "isapre";
  return "both";
}

/** Planes con MEV grupal (SMA). Se exporta para pruebas y para la ficha. */
export const plansWithGroupMev = (Object.keys(plans) as PlanCode[]).filter(
  (c) => (plans[c].composition as Record<string, number | undefined>).MEV_GROUP_SMA,
);
