/**
 * Gestor de los 4 protocolos obligatorios. Cada caso tiene tres pasos con
 * plazo desde la apertura: 24 h, 48 h y 10 días (corridos). La base fija los
 * plazos, exige el orden de los pasos y guarda la bitácora sin edición.
 *
 * El caso nunca guarda el RUT ni datos clínicos del estudiante: solo el
 * código interno que asigna el colegio y un resumen de hechos.
 */
import { z } from "zod";
import { education } from "@/config/koinonos.config";

export type ProtocolCode = (typeof education.protocols)[number]["code"];
export const protocolCodes = education.protocols.map((p) => p.code) as [ProtocolCode, ...ProtocolCode[]];
export const protocolName = Object.fromEntries(education.protocols.map((p) => [p.code, p.name])) as Record<ProtocolCode, string>;

export type ProtocolStatus = "OPENED" | "IN_PROGRESS" | "CLOSED" | "OVERDUE";
export const protocolStatusLabel: Record<ProtocolStatus, string> = {
  OPENED: "Abierto", IN_PROGRESS: "En curso", CLOSED: "Cerrado", OVERDUE: "Con plazo vencido",
};

export const stepNames = ["Primera respuesta (24 h)", "Comunicación y medidas (48 h)", "Resolución y seguimiento (10 días)"] as const;

/**
 * Orientación que se muestra al abrir cada protocolo. Resume deberes
 * generales; el procedimiento exacto es el del Reglamento Interno del colegio.
 */
export const protocolGuidance: Record<ProtocolCode, string[]> = {
  DEC_TEA: [
    "Prioriza la seguridad del estudiante y del grupo; usa los apoyos acordados en su plan (Ley 21.545, Ley TEA).",
    "Avisa a la familia el mismo día y registra qué ocurrió, sin juicios ni diagnósticos.",
  ],
  SUICIDAL_BEHAVIOR: [
    "Si hay riesgo inminente: no dejes solo al estudiante, llama al SAMU 131 y avisa a la familia de inmediato.",
    "Línea de Prevención del Suicidio *4141: gratuita, todos los días, las 24 horas.",
    "Puedes emitir un código Fast-Track Tramo 3 para que la familia acceda a evaluación prioritaria en Koinonos.",
  ],
  DIGITAL_VIOLENCE: [
    "Resguarda la evidencia (capturas con fecha) sin reenviarla ni difundirla.",
    "Si hay indicios de delito, la dirección debe denunciar dentro de 24 horas (arts. 175 y 176 del Código Procesal Penal).",
  ],
  ALCOHOL_DRUGS: [
    "Prioriza el cuidado: si hay intoxicación, llama al SAMU 131.",
    "Si hay indicios de tráfico o de otro delito, la dirección debe denunciar dentro de 24 horas (arts. 175 y 176 del Código Procesal Penal).",
  ],
};

const RUT_LIKE = /\b\d{1,2}\.?\d{3}\.?\d{3}\s*-\s*[0-9kK]\b/;
const noRut = (v: string) => !RUT_LIKE.test(v);

export const OpenProtocolInput = z.object({
  protocol: z.enum(protocolCodes),
  studentRef: z.string().trim().min(2).max(40).refine(noRut, "Usa el código interno del estudiante, no su RUT"),
  courseLabel: z.string().trim().min(2).max(40).optional(),
  summary: z.string().trim().max(1000).refine(noRut, "El resumen no debe incluir RUT").default(""),
});
export type OpenProtocolInput = z.infer<typeof OpenProtocolInput>;

export const ProtocolStepInput = z.object({
  step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  note: z.string().trim().min(3).max(2000).refine(noRut, "La nota no debe incluir RUT"),
});

export const ProtocolNoteInput = z.object({
  note: z.string().trim().min(3).max(2000).refine(noRut, "La nota no debe incluir RUT"),
});

export type StepState = "A_TIEMPO" | "ATRASADO" | "PENDIENTE" | "VENCIDO";
export const stepStateLabel: Record<StepState, string> = {
  A_TIEMPO: "Hecho a tiempo", ATRASADO: "Hecho con atraso", PENDIENTE: "Pendiente", VENCIDO: "Plazo vencido",
};

export interface ProtocolCaseTimes {
  due24hAt: Date; due48hAt: Date; due10dAt: Date;
  step24hDoneAt: Date | null; step48hDoneAt: Date | null; step10dDoneAt: Date | null;
}

export function stepStates(c: ProtocolCaseTimes, now = new Date()): [StepState, StepState, StepState] {
  const one = (due: Date, done: Date | null): StepState =>
    done ? (done.getTime() <= due.getTime() ? "A_TIEMPO" : "ATRASADO") : now.getTime() > due.getTime() ? "VENCIDO" : "PENDIENTE";
  return [one(c.due24hAt, c.step24hDoneAt), one(c.due48hAt, c.step48hDoneAt), one(c.due10dAt, c.step10dDoneAt)];
}

/** Próximo paso pendiente y su plazo (null si el caso terminó). */
export function nextStep(c: ProtocolCaseTimes): { step: 1 | 2 | 3; dueAt: Date } | null {
  if (!c.step24hDoneAt) return { step: 1, dueAt: c.due24hAt };
  if (!c.step48hDoneAt) return { step: 2, dueAt: c.due48hAt };
  if (!c.step10dDoneAt) return { step: 3, dueAt: c.due10dAt };
  return null;
}

/** Cumplimiento de plazos de un conjunto de casos (para la carpeta SEP y el tablero). */
export function compliance(cases: ProtocolCaseTimes[], now = new Date()) {
  let onTime = 0, late = 0, overdue = 0, pending = 0;
  for (const c of cases) {
    for (const s of stepStates(c, now)) {
      if (s === "A_TIEMPO") onTime++;
      else if (s === "ATRASADO") late++;
      else if (s === "VENCIDO") overdue++;
      else pending++;
    }
  }
  const evaluated = onTime + late + overdue;
  return { onTime, late, overdue, pending, onTimePct: evaluated === 0 ? null : Math.round((1000 * onTime) / evaluated) / 10 };
}
