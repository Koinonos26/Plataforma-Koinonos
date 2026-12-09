/**
 * Ficha clínica unificada, etapa 1: episodio de atención, formulación de caso,
 * plan de tratamiento clínico y objetivos.
 *
 * Fundamento (ver documento "Ficha clínica unificada Koinonos"):
 *  - Formulación colaborativa y revisable (Kuyken et al., 2009), modelo de las 5 P.
 *  - Objetivos acordados con criterio observable (Tryon et al., 2018).
 *  - Plan revisado cada 5 sesiones con los datos ROM a la vista (de Jong et al., 2021).
 */
import { z } from "zod";

/** La formulación debe estar firmada antes de la sesión 4 del episodio. */
export const FORMULATION_BY_SESSION = 3;
/** El plan se revisa cada 5 sesiones (la revisión llega en la etapa 3). */
export const PLAN_REVIEW_EVERY = 5;
export const MAX_ACTIVE_GOALS = 3;

const text = (max: number) => z.string().trim().max(max);

export const EpisodeOpenInput = z.object({
  /** Motivo de consulta con las palabras del paciente. */
  reason: z.string().trim().min(5, "Escribe el motivo de consulta.").max(2000),
});

/** Formulación de caso (modelo de las 5 P). */
export const FormulationContent = z.object({
  presenting: text(4000),
  predisposing: text(3000),
  precipitating: text(3000),
  perpetuating: text(3000),
  protective: text(3000),
  hypothesis: text(4000),
});
export type FormulationContent = z.infer<typeof FormulationContent>;

export const formulationFields: { key: keyof FormulationContent; label: string; hint: string; required: boolean }[] = [
  { key: "presenting", label: "Problema actual", hint: "Qué le pasa hoy, desde cuándo y cómo afecta su vida diaria.", required: true },
  { key: "predisposing", label: "Factores predisponentes", hint: "Historia, vínculos tempranos, temperamento, antecedentes familiares.", required: false },
  { key: "precipitating", label: "Factores precipitantes", hint: "Qué desencadenó la consulta ahora.", required: false },
  { key: "perpetuating", label: "Factores que lo mantienen", hint: "Pensamientos, conductas, relaciones o contextos que sostienen el problema.", required: true },
  { key: "protective", label: "Recursos y factores protectores", hint: "Fortalezas, redes de apoyo, fe, trabajo, logros previos.", required: false },
  { key: "hypothesis", label: "Hipótesis integradora", hint: "En pocas líneas: por qué ocurre y qué debería cambiar para que mejore.", required: true },
];

export function isFormulationSignable(c: FormulationContent): boolean {
  return c.presenting.length >= 10 && c.perpetuating.length >= 10 && c.hypothesis.length >= 10;
}

export const PlanFrequency = z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY", "OTHER"]);
export const frequencyLabel: Record<z.infer<typeof PlanFrequency>, string> = {
  WEEKLY: "Semanal", BIWEEKLY: "Quincenal", MONTHLY: "Mensual", OTHER: "Otra",
};

export const RomChoice = z.enum(["PHQ9", "GAD7", "BAT12"]);

/** Plan de tratamiento clínico. Los objetivos van aparte (tienen estado propio). */
export const PlanContent = z.object({
  interventions: text(4000),
  frequency: PlanFrequency,
  estimatedSessions: z.coerce.number().int().min(1).max(60),
  measures: z.array(RomChoice).max(3).default([]),
  otherMeasures: text(500).default(""),
  agreedWithPatient: z.boolean(),
});
export type PlanContent = z.infer<typeof PlanContent>;

export function isPlanSignable(c: PlanContent, activeGoals: number): { ok: true } | { ok: false; reason: "INTERVENTIONS" | "AGREEMENT" | "GOALS" } {
  if (c.interventions.length < 10) return { ok: false, reason: "INTERVENTIONS" };
  if (!c.agreedWithPatient) return { ok: false, reason: "AGREEMENT" };
  if (activeGoals < 1) return { ok: false, reason: "GOALS" };
  return { ok: true };
}

export const DocSaveInput = <T extends z.ZodTypeAny>(content: T) =>
  z.object({ content, sign: z.boolean().default(false) });

export const GoalInput = z.object({
  title: z.string().trim().min(5, "Escribe el objetivo.").max(300),
  criterion: z.string().trim().min(5, "Escribe cómo sabremos que se logró.").max(300),
});

export const GoalStatusInput = z.object({ status: z.enum(["ACHIEVED", "PARTIAL", "DROPPED"]) });
export const goalStatusLabel: Record<"ACTIVE" | "ACHIEVED" | "PARTIAL" | "DROPPED", string> = {
  ACTIVE: "En curso", ACHIEVED: "Logrado", PARTIAL: "Logro parcial", DROPPED: "Descartado",
};

export const episodeReasonAad = (patientId: string) => `care_episodes.reason_enc:${patientId}`;
export const formulationAad = (patientId: string) => `case_formulations.content_enc:${patientId}`;
export const planAad = (patientId: string) => `treatment_plans.content_enc:${patientId}`;
export const goalAad = (patientId: string, field: "title" | "criterion") => `treatment_goals.${field}_enc:${patientId}`;

/* -------------------------------------------------------------------------- */
/* Próximos pasos del proceso (portada del expediente)                         */
/* -------------------------------------------------------------------------- */

export interface ProcessState {
  consentComplete: boolean;
  hasOpenEpisode: boolean;
  /** Sesiones realizadas dentro del episodio abierto. */
  sessionsDone: number;
  formulationSigned: boolean;
  formulationDraft: boolean;
  activeGoals: number;
  planSigned: boolean;
  planDraft: boolean;
  /** Sesiones realizadas desde la última versión firmada del plan. */
  sessionsSincePlan: number;
}

export interface ProcessStep {
  key: "consent" | "episode" | "formulation" | "goals" | "plan" | "review";
  text: string;
  tone: "done" | "pending" | "late";
}

/** Lista corta de lo que falta en el proceso, con lo atrasado primero. */
export function processSteps(s: ProcessState): ProcessStep[] {
  const steps: ProcessStep[] = [];
  steps.push(s.consentComplete
    ? { key: "consent", text: "Consentimiento firmado", tone: "done" }
    : { key: "consent", text: "Falta el consentimiento: no se puede iniciar tratamiento", tone: "late" });
  if (!s.hasOpenEpisode) {
    steps.push({ key: "episode", text: "Abrir el episodio de atención con el motivo de consulta", tone: "pending" });
    return order(steps);
  }
  steps.push({ key: "episode", text: `Episodio abierto · ${s.sessionsDone} ${s.sessionsDone === 1 ? "sesión realizada" : "sesiones realizadas"}`, tone: "done" });

  if (s.formulationSigned) steps.push({ key: "formulation", text: "Formulación de caso firmada", tone: "done" });
  else {
    const late = s.sessionsDone >= FORMULATION_BY_SESSION;
    steps.push({
      key: "formulation",
      text: late
        ? `Formulación atrasada: debía quedar firmada al cerrar la sesión ${FORMULATION_BY_SESSION}`
        : `${s.formulationDraft ? "Terminar y firmar" : "Escribir"} la formulación antes de la sesión ${FORMULATION_BY_SESSION + 1}`,
      tone: late ? "late" : "pending",
    });
  }

  if (s.activeGoals > 0) steps.push({ key: "goals", text: `${s.activeGoals} ${s.activeGoals === 1 ? "objetivo en curso" : "objetivos en curso"}`, tone: "done" });
  else steps.push({ key: "goals", text: "Acordar con el paciente de 1 a 3 objetivos", tone: s.sessionsDone > FORMULATION_BY_SESSION ? "late" : "pending" });

  if (s.planSigned) {
    const due = s.sessionsSincePlan >= PLAN_REVIEW_EVERY;
    steps.push(due
      ? { key: "review", text: `Revisar el plan: van ${s.sessionsSincePlan} sesiones desde la última versión`, tone: "late" }
      : { key: "plan", text: "Plan de tratamiento firmado", tone: "done" });
  } else {
    const late = s.sessionsDone > FORMULATION_BY_SESSION;
    steps.push({
      key: "plan",
      text: late ? "Plan de tratamiento atrasado: firmarlo antes de seguir" : `${s.planDraft ? "Terminar y firmar" : "Escribir"} el plan de tratamiento`,
      tone: late ? "late" : "pending",
    });
  }
  return order(steps);
}

function order(steps: ProcessStep[]): ProcessStep[] {
  const rank = { late: 0, pending: 1, done: 2 } as const;
  return steps.map((s, i) => ({ s, i })).sort((a, b) => rank[a.s.tone] - rank[b.s.tone] || a.i - b.i).map((x) => x.s);
}
