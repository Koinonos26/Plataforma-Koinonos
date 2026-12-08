/**
 * Tamizaje universal Dual-Factor (Suldo y Shaffer, 2008): cruza bienestar
 * subjetivo con síntomas y clasifica en cuatro grupos. El equipo Koinonos
 * registra el resultado agregado por curso; el colegio ve el reporte con
 * k-anonimato (education.screening_report en la base).
 *
 * Límites: el tamizaje no diagnostica. Los grupos orientan apoyos de Tramo 2
 * y 3 dentro del modelo MTSS; no reemplazan la evaluación clínica.
 */
import { z } from "zod";
import { education } from "@/config/koinonos.config";

export const cycles = ["PARVULARIA", "BASICA_1", "BASICA_2", "MEDIA"] as const;
export type SchoolCycle = (typeof cycles)[number];

export const cycleLabel: Record<SchoolCycle, string> = {
  PARVULARIA: "Educación Parvularia",
  BASICA_1: "1.° a 4.° básico",
  BASICA_2: "5.° a 8.° básico",
  MEDIA: "Enseñanza media",
};

/**
 * Ciclo a partir del nombre del curso ("7.° básico B", "2° Medio A", "Kínder",
 * "NT2"). Devuelve null si no se reconoce, para que quien registra lo elija.
 */
export function cycleFromCourse(label: string): SchoolCycle | null {
  const t = label.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\b(pre-?kinder|kinder|nt ?[12]|sala cuna|nivel medio|parvul)/.test(t)) return "PARVULARIA";
  const n = /(\d{1,2})\.?\s*(?:°|º|o\b|ro\b|do\b|to\b|vo\b|mo\b|no\b|er\b)?\.?\s*(basico|medio|b\b|m\b)/.exec(t);
  if (!n) return null;
  const grade = Number(n[1]);
  const isMedia = (n[2] ?? "").startsWith("m");
  if (isMedia) return grade >= 1 && grade <= 4 ? "MEDIA" : null;
  if (grade >= 1 && grade <= 4) return "BASICA_1";
  if (grade >= 5 && grade <= 8) return "BASICA_2";
  return null;
}

export const ScreeningCourseInput = z
  .object({
    courseLabel: z.string().trim().min(2).max(40),
    cycle: z.enum(cycles),
    respondents: z.number().int().min(0).max(80),
    completeMentalHealth: z.number().int().min(0),
    vulnerable: z.number().int().min(0),
    symptomaticButContent: z.number().int().min(0),
    troubled: z.number().int().min(0),
    internalizingFlags: z.number().int().min(0),
  })
  .superRefine((v, ctx) => {
    if (v.completeMentalHealth + v.vulnerable + v.symptomaticButContent + v.troubled !== v.respondents) {
      ctx.addIssue({ code: "custom", path: ["respondents"], message: "Los cuatro grupos deben sumar el total de respondentes" });
    }
    if (v.internalizingFlags > v.respondents) {
      ctx.addIssue({ code: "custom", path: ["internalizingFlags"], message: "No puede haber más alertas internalizantes que respondentes" });
    }
  });
export type ScreeningCourseInput = z.infer<typeof ScreeningCourseInput>;

export const ScreeningBatchInput = z.object({
  year: z.number().int().min(2024).max(2100),
  cut: z.union([z.literal(1), z.literal(2)]),
  courses: z.array(ScreeningCourseInput).min(1).max(120),
});

export interface ScreeningGroup {
  groupLabel: string;
  cycle: SchoolCycle;
  mergedCourses: number;
  respondents: number;
  completeMentalHealth: number;
  vulnerable: number;
  symptomaticButContent: number;
  troubled: number;
  internalizingFlags: number;
}

export type AlertLevel = "ALTA" | "MEDIA" | "SIN_ALERTA";

const pct = (n: number, d: number) => (d === 0 ? 0 : Math.round((1000 * n) / d) / 10);

export function groupShares(g: ScreeningGroup) {
  return {
    completeMentalHealthPct: pct(g.completeMentalHealth, g.respondents),
    vulnerablePct: pct(g.vulnerable, g.respondents),
    symptomaticButContentPct: pct(g.symptomaticButContent, g.respondents),
    troubledPct: pct(g.troubled, g.respondents),
    internalizingPct: pct(g.internalizingFlags, g.respondents),
  };
}

/** Nivel de alerta agregada del curso o grupo (umbrales en koinonos.config.ts). */
export function alertLevel(g: ScreeningGroup): AlertLevel {
  const s = groupShares(g);
  const { high, medium } = education.screeningAlerts;
  if (s.troubledPct >= high.troubledPct || s.troubledPct + s.vulnerablePct >= high.troubledPlusVulnerablePct) return "ALTA";
  if (s.troubledPct >= medium.troubledPct || s.internalizingPct >= medium.internalizingPct) return "MEDIA";
  return "SIN_ALERTA";
}

/** Resumen por ciclo para el tablero (solo con grupos que ya cumplen k). */
export function cycleSummary(groups: ScreeningGroup[]) {
  return cycles
    .map((c) => {
      const gs = groups.filter((g) => g.cycle === c);
      const sum = (k: keyof ScreeningGroup) => gs.reduce((a, g) => a + (g[k] as number), 0);
      const total: ScreeningGroup = {
        groupLabel: cycleLabel[c], cycle: c, mergedCourses: sum("mergedCourses"), respondents: sum("respondents"),
        completeMentalHealth: sum("completeMentalHealth"), vulnerable: sum("vulnerable"),
        symptomaticButContent: sum("symptomaticButContent"), troubled: sum("troubled"), internalizingFlags: sum("internalizingFlags"),
      };
      return { ...total, label: cycleLabel[c], groups: gs.length, ...groupShares(total), alert: alertLevel(total) };
    })
    .filter((c) => c.groups > 0);
}

export const alertLabel: Record<AlertLevel, string> = { ALTA: "Alerta alta", MEDIA: "Alerta media", SIN_ALERTA: "Sin alerta" };
