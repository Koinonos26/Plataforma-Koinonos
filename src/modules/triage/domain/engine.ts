/**
 * Motor de triaje determinista (12 ítems).
 *
 * Función pura: mismas respuestas, mismo resultado; sin red, sin base de datos,
 * sin azar. Evalúa los bloques en orden estricto A → B → B2 → C → D → E y el
 * bloque B corta la ejecución (cortocircuito de seguridad).
 *
 *  A   Tipo de consultante y código escolar.
 *  B   Bloqueo vital: q3 (plan suicida 48 h / psicosis aguda) o q4 (abstinencia
 *      severa). Bloquea el pago, registra incidente y muestra contención.
 *  B2  VIF activa (q5): bloquea S4 (pareja), recomienda S2/D2; si hay un NNA
 *      involucrado, alerta interna Art. 175 CPP.
 *  C   PHQ-4 (0–12) + impacto funcional (q7) + fármacos (q8) → semáforo.
 *  D   Sustancias (q9) o conducta compulsiva severa (q10) → S6 forzado, MEV
 *      solo individual (se bloquean planes con SMA grupal).
 *  E   Psicometría/TEA/TDAH (q11) → S5; sueño/metabólico (q12) → ruta MEV.
 *
 * La pantalla "Dos Caminos" siempre incluye la Puerta D0, salvo bloqueo vital.
 */
import { z } from "zod";
import { plans, triage as triageConfig, type PlanCode } from "@/config/koinonos.config";
import { TRIAGE_ENGINE_VERSION } from "./questions";

/* -------------------------------------------------------------------------- */
/* Entrada                                                                     */
/* -------------------------------------------------------------------------- */

const score03 = z.number().int().min(0).max(3);

export const TriageAnswers = z.object({
  q1: z.enum(["MINOR_UNDER_18", "ADULT", "COUPLE_FAMILY"]),
  q2: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{4,20}$/, "Código no válido")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  q3: z.object({ suicidePlan48h: z.boolean(), acutePsychosis: z.boolean() }),
  q4: z.object({ severeWithdrawal: z.boolean() }),
  q5: z.object({ vifOrProtectiveOrder: z.boolean(), involvesMinor: z.boolean() }),
  q6: z.tuple([score03, score03, score03, score03]),
  q7: score03,
  q8: z.enum(["NONE", "PAST", "CURRENT"]),
  q9: z.enum(["NONE", "MILD", "SEVERE"]),
  q10: z.object({
    severe: z.boolean(),
    types: z.array(z.enum(["GAMBLING", "VIDEOGAMES", "PORNOGRAPHY", "BINGE_EATING"])).max(4),
  }),
  q11: z.object({
    request: z.enum(["NONE", "TEA", "TDAH", "LEARNING", "OTHER"]),
    wantsDirectChildPsychiatry: z.boolean(),
  }),
  q12: score03,
});
export type TriageAnswers = z.infer<typeof TriageAnswers>;

export const Insurance = z.enum(["FONASA", "ISAPRE", "NONE", "OTHER"]);
export type Insurance = z.infer<typeof Insurance>;

export const EntryChannel = z.enum(["LIBRE", "CONVENIO_UNION", "COLEGIO_ADVENTISTA", "QR_WEBINAR"]);
export type EntryChannel = z.infer<typeof EntryChannel>;

export const TriageInput = z.object({
  answers: TriageAnswers,
  insurance: Insurance,
  entryChannel: EntryChannel.default("LIBRE"),
});
export type TriageInput = z.input<typeof TriageInput>;

/* -------------------------------------------------------------------------- */
/* Salida                                                                      */
/* -------------------------------------------------------------------------- */

export type TriageOutcome = "VITAL_BLOCK" | "VIF_PROTECTED_ROUTE" | "ADDICTION_S6" | "PSYCHOMETRY_S5" | "STANDARD";
export type WellbeingLight = "GREEN" | "YELLOW" | "ORANGE" | "RED";
export type Phq4Band = "normal" | "mild" | "moderate" | "severe";
export type IncidentKind =
  | "SUICIDE_RISK_ACTIVE_PLAN"
  | "ACUTE_PSYCHOSIS"
  | "SEVERE_WITHDRAWAL"
  | "VIF_ACTIVE"
  | "CHILD_PROTECTION_ART175";

export type MessageCode =
  | "VITAL_CONTAINMENT"
  | "VIF_PROTECTED_ROUTE"
  | "ART175_INTERNAL_ALERT"
  | "ADDICTION_PROGRAM"
  | "PSYCHOMETRY_FIRST"
  | "CHILD_PSYCHIATRY_EDUCATIONAL"
  | "MEV_FOCUS"
  | "MEDICATION_PSYCHIATRY"
  | "SUBSTANCE_MILD_WATCH"
  | "SCHOOL_REFERRAL";

export interface TriageResult {
  engineVersion: string;
  outcome: TriageOutcome;
  light: WellbeingLight;
  phq4Score: number;
  phq4Band: Phq4Band;
  /** GAD-2 (ítems 1–2) y PHQ-2 (ítems 3–4) por separado, 0–6 cada uno. */
  anxietyScore: number;
  depressionScore: number;
  checkoutBlocked: boolean;
  incidents: IncidentKind[];
  /** Planes en orden de recomendación (el primero es el sugerido). */
  recommendedPlans: PlanCode[];
  blockedPlans: PlanCode[];
  /** "Dos Caminos": D0 siempre; Fonasa y planes Isapre según bloqueos. */
  paths: {
    d0: PlanCode | null;
    fonasa: PlanCode[];
    isapre: PlanCode[];
    /** Camino a destacar según la previsión declarada. */
    highlighted: "fonasa" | "isapre" | "both";
  };
  messages: MessageCode[];
  /** Reglas que se activaron, en orden de evaluación (trazabilidad para auditoría). */
  firedRules: string[];
  emergencyLines: { label: string; dial: string }[];
}

/* -------------------------------------------------------------------------- */
/* Motor                                                                       */
/* -------------------------------------------------------------------------- */

const lightOrder: WellbeingLight[] = ["GREEN", "YELLOW", "ORANGE", "RED"];
const raise = (l: WellbeingLight, min: WellbeingLight): WellbeingLight =>
  lightOrder[Math.max(lightOrder.indexOf(l), lightOrder.indexOf(min))]!;
const bump = (l: WellbeingLight): WellbeingLight => lightOrder[Math.min(lightOrder.indexOf(l) + 1, 3)]!;

export function phq4Band(score: number): Phq4Band {
  const b = triageConfig.phq4.bands;
  if (score <= b.normal[1]) return "normal";
  if (score <= b.mild[1]) return "mild";
  if (score <= b.moderate[1]) return "moderate";
  return "severe";
}

const bandLight: Record<Phq4Band, WellbeingLight> = { normal: "GREEN", mild: "YELLOW", moderate: "ORANGE", severe: "RED" };

/** Planes que incluyen MEV grupal (SMA): prohibidos cuando el MEV debe ser individual. */
const plansWithGroupMev = (Object.keys(plans) as PlanCode[]).filter(
  (c) => (plans[c].composition as Record<string, number | undefined>).MEV_GROUP_SMA,
);

const ALL_PAID: PlanCode[] = ["D1", "D2", "FONASA", "S1", "S2", "S3", "S4", "S5", "S6"];

export function evaluateTriage(rawInput: TriageInput): TriageResult {
  const { answers: a, insurance } = TriageInput.parse(rawInput);
  const fired: string[] = [];
  const messages: MessageCode[] = [];
  const incidents: IncidentKind[] = [];
  const blocked = new Set<PlanCode>();
  /** Puntaje por plan: mayor = más recomendado. Solo entran planes con razón clínica. */
  const score = new Map<PlanCode, number>();
  const prefer = (plan: PlanCode, weight: number) => score.set(plan, (score.get(plan) ?? 0) + weight);

  const anxiety = a.q6[0] + a.q6[1];
  const depression = a.q6[2] + a.q6[3];
  const phq4 = anxiety + depression;
  const band = phq4Band(phq4);

  // ---- Bloque A ------------------------------------------------------------
  fired.push(`A:consultant=${a.q1}`);
  if (a.q2) {
    fired.push("A:school_referral_code");
    messages.push("SCHOOL_REFERRAL");
  }

  // ---- Bloque B: bloqueo vital (cortocircuito) -----------------------------
  if (a.q3.suicidePlan48h) incidents.push("SUICIDE_RISK_ACTIVE_PLAN");
  if (a.q3.acutePsychosis) incidents.push("ACUTE_PSYCHOSIS");
  if (a.q4.severeWithdrawal) incidents.push("SEVERE_WITHDRAWAL");
  if (incidents.length > 0) {
    fired.push(...incidents.map((i) => `B:${i}`));
    return {
      engineVersion: TRIAGE_ENGINE_VERSION,
      outcome: "VITAL_BLOCK",
      light: "RED",
      phq4Score: phq4,
      phq4Band: band,
      anxietyScore: anxiety,
      depressionScore: depression,
      checkoutBlocked: true,
      incidents,
      recommendedPlans: [],
      blockedPlans: ["D0", ...ALL_PAID],
      paths: { d0: null, fonasa: [], isapre: [], highlighted: highlight(insurance) },
      messages: ["VITAL_CONTAINMENT"],
      firedRules: fired,
      emergencyLines: [...triageConfig.emergencyLines],
    };
  }

  let outcome: TriageOutcome = "STANDARD";
  let light: WellbeingLight = bandLight[band];

  // ---- Bloque B2: VIF activa ----------------------------------------------
  // El enunciado se muestra a todo consultante; en consultas individuales
  // también conviene la ruta protegida y la alerta interna.
  const vif = a.q5.vifOrProtectiveOrder;
  if (vif) {
    outcome = "VIF_PROTECTED_ROUTE";
    incidents.push("VIF_ACTIVE");
    for (const p of triageConfig.rules.vifBlockedPlans) blocked.add(p);
    prefer("S2", 50);
    prefer("D2", 45);
    messages.push("VIF_PROTECTED_ROUTE");
    fired.push("B2:vif_blocks_S4");
    if (a.q5.involvesMinor || a.q1 === "MINOR_UNDER_18") {
      incidents.push("CHILD_PROTECTION_ART175");
      messages.push("ART175_INTERNAL_ALERT");
      fired.push("B2:art175_minor_involved");
    }
    light = raise(light, "ORANGE");
  } else if (a.q1 === "COUPLE_FAMILY") {
    prefer("S4", 40);
    fired.push("A:couple_route_S4");
  }

  // ---- Bloque C: PHQ-4, impacto funcional, fármacos ------------------------
  fired.push(`C:phq4=${phq4}:${band}`);
  if (a.q7 >= 2) {
    light = bump(light);
    fired.push("C:functional_impact_raises_light");
  }
  const severity = lightOrder.indexOf(light);
  if (severity >= 2) {
    // Moderado/severo: planes con psiquiatría y continuidad.
    prefer("S2", 30);
    prefer("S1", 28);
    prefer("D2", 20);
  } else if (severity === 1) {
    prefer("S1", 18);
    prefer("D1", 16);
    prefer("S3", 14);
  } else {
    prefer("D1", 12);
    prefer("S3", 10);
  }
  if (a.q8 === "CURRENT") {
    prefer("D2", 15);
    prefer("S2", 10);
    prefer("S1", 8);
    messages.push("MEDICATION_PSYCHIATRY");
    fired.push("C:current_medication_psychiatry");
  }

  // ---- Bloque D: adicciones y conductas compulsivas ------------------------
  const addiction = a.q9 === "SEVERE" || a.q10.severe;
  if (addiction) {
    if (outcome === "STANDARD") outcome = "ADDICTION_S6";
    // S6 forzado: MEV 100 % individual, nunca grupal.
    for (const p of plansWithGroupMev) blocked.add(p);
    prefer("S6", 1000);
    messages.push("ADDICTION_PROGRAM");
    fired.push(a.q9 === "SEVERE" ? "D:substances_severe_S6" : "D:compulsive_severe_S6");
    light = raise(light, "ORANGE");
  } else if (a.q9 === "MILD") {
    messages.push("SUBSTANCE_MILD_WATCH");
    fired.push("D:substances_mild_watch");
  }

  // ---- Bloque E: psicometría y carga metabólica/sueño ----------------------
  if (a.q11.request !== "NONE") {
    if (outcome === "STANDARD") outcome = "PSYCHOMETRY_S5";
    prefer("S5", addiction ? 0 : 500);
    messages.push("PSYCHOMETRY_FIRST");
    fired.push(`E:psychometry_${a.q11.request}_S5`);
  }
  if (a.q11.wantsDirectChildPsychiatry && a.q1 === "MINOR_UNDER_18") {
    // No es un error: se explica que el psicodiagnóstico va primero.
    prefer("S5", addiction ? 0 : 500);
    messages.push("CHILD_PSYCHIATRY_EDUCATIONAL");
    fired.push("E:child_psychiatry_via_psychodiagnosis");
    if (outcome === "STANDARD") outcome = "PSYCHOMETRY_S5";
  }
  if (a.q12 >= 2) {
    prefer("S3", 25);
    prefer("D1", 20);
    messages.push("MEV_FOCUS");
    fired.push("E:metabolic_sleep_mev_route");
  }

  // S6 forzado: solo se ofrece el Programa Libertad (y la Puerta D0).
  if (addiction) for (const p of ALL_PAID) if (p !== "S6") blocked.add(p);

  const recommendedPlans = [...score.entries()]
    .filter(([p, s]) => s > 0 && !blocked.has(p))
    .sort((x, y) => y[1] - x[1] || ALL_PAID.indexOf(x[0]) - ALL_PAID.indexOf(y[0]))
    .map(([p]) => p);

  const isapre = ALL_PAID.filter((p) => p !== "FONASA" && !blocked.has(p)).sort(
    (x, y) => rank(recommendedPlans, x) - rank(recommendedPlans, y),
  );
  const fonasa: PlanCode[] = blocked.has("FONASA") ? [] : ["FONASA"];

  return {
    engineVersion: TRIAGE_ENGINE_VERSION,
    outcome,
    light,
    phq4Score: phq4,
    phq4Band: band,
    anxietyScore: anxiety,
    depressionScore: depression,
    checkoutBlocked: false,
    incidents,
    recommendedPlans,
    blockedPlans: ALL_PAID.filter((p) => blocked.has(p)),
    paths: { d0: "D0", fonasa, isapre, highlighted: highlight(insurance) },
    messages,
    firedRules: fired,
    emergencyLines: [],
  };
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
