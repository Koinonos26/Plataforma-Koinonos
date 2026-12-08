/**
 * CICO Internalizante (Check-In/Check-Out adaptado a dificultades
 * internalizantes; Hunter et al., 2014): apoyo de Tramo 2 con un mentor que
 * revisa con el estudiante una tarjeta diaria de metas. La regla de decisión
 * usa la proporción de días en que el estudiante alcanza la meta de puntos.
 *
 * Decisión sugerida (la toma el equipo, no el sistema):
 *  - Con menos de `minDaysForDecision` registros: seguir registrando.
 *  - Si cumple la meta en ≥ successDaysPct % de los días y ya pasaron
 *    `reviewAfterSchoolDays`: retiro gradual (FADED).
 *  - Si no la cumple al llegar a la revisión: escalar a Tramo 3 (Fast-Track).
 *  - Antes de la revisión: continuar.
 */
import { z } from "zod";
import { education } from "@/config/koinonos.config";

export interface CicoDay { day: string; pointsEarned: number; pointsPossible: number; checkedIn: boolean; checkedOut: boolean }

export type CicoRecommendation = "REGISTRAR_MAS" | "CONTINUAR" | "RETIRO_GRADUAL" | "ESCALAR_TRAMO_3";
export const cicoRecommendationLabel: Record<CicoRecommendation, string> = {
  REGISTRAR_MAS: "Faltan registros para decidir",
  CONTINUAR: "Continuar con CICO",
  RETIRO_GRADUAL: "Evaluar retiro gradual",
  ESCALAR_TRAMO_3: "Evaluar paso a Tramo 3",
};

export const cicoStatusLabel: Record<string, string> = {
  ACTIVE: "En CICO", FADED: "Retiro gradual", ESCALATED: "Derivado a Tramo 3", CLOSED: "Cerrado",
};

export const dayPct = (d: Pick<CicoDay, "pointsEarned" | "pointsPossible">) =>
  d.pointsPossible === 0 ? 0 : Math.round((1000 * d.pointsEarned) / d.pointsPossible) / 10;

export function cicoSummary(days: CicoDay[], goalPct: number = education.cico.defaultGoalPct) {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const pcts = sorted.map(dayPct);
  const meeting = pcts.filter((p) => p >= goalPct).length;
  const avg = pcts.length === 0 ? null : Math.round((10 * pcts.reduce((a, b) => a + b, 0)) / pcts.length) / 10;
  const meetingPct = pcts.length === 0 ? null : Math.round((1000 * meeting) / pcts.length) / 10;
  const last = pcts.slice(-10);
  const prev = pcts.slice(-20, -10);
  const mean = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
  const lastMean = mean(last), prevMean = mean(prev);
  const trend: "SUBE" | "BAJA" | "ESTABLE" | null =
    lastMean === null || prevMean === null ? null : lastMean - prevMean >= 5 ? "SUBE" : prevMean - lastMean >= 5 ? "BAJA" : "ESTABLE";
  const checkInRate = sorted.length === 0 ? null : Math.round((1000 * sorted.filter((d) => d.checkedIn).length) / sorted.length) / 10;

  const { minDaysForDecision, reviewAfterSchoolDays, successDaysPct } = education.cico;
  let recommendation: CicoRecommendation;
  if (sorted.length < minDaysForDecision) recommendation = "REGISTRAR_MAS";
  else if (sorted.length < reviewAfterSchoolDays) recommendation = "CONTINUAR";
  else recommendation = (meetingPct ?? 0) >= successDaysPct ? "RETIRO_GRADUAL" : "ESCALAR_TRAMO_3";

  return { days: sorted.length, avgPct: avg, daysMeetingGoal: meeting, meetingPct, trend, checkInRate, recommendation, series: sorted.map((d, i) => ({ day: d.day, pct: pcts[i] })) };
}

const RUT_LIKE = /\b\d{1,2}\.?\d{3}\.?\d{3}\s*-\s*[0-9kK]\b/;

export const CicoEnrollInput = z.object({
  studentRef: z.string().trim().min(2).max(40).refine((v) => !RUT_LIKE.test(v), "Usa el código interno del estudiante, no su RUT"),
  courseLabel: z.string().trim().min(2).max(40),
  mentorLabel: z.string().trim().min(2).max(80),
  goalPct: z.number().int().min(50).max(100).default(education.cico.defaultGoalPct),
});

export const CicoPointsInput = z.object({
  day: z.iso.date(),
  pointsEarned: z.number().int().min(0).max(100),
  pointsPossible: z.number().int().min(1).max(100),
  checkedIn: z.boolean().default(true),
  checkedOut: z.boolean().default(true),
}).refine((v) => v.pointsEarned <= v.pointsPossible, { path: ["pointsEarned"], message: "Los puntos logrados no pueden superar los posibles" });

export const CicoStatusInput = z.object({ status: z.enum(["FADED", "ESCALATED", "CLOSED"]) });
