/**
 * Evoluciones clínicas (DS 41 MINSAL).
 *
 * El contenido se guarda cifrado (AES-256-GCM, AAD ligado al paciente) y su
 * SHA-256 en claro. El hash se calcula sobre una serialización canónica
 * (claves ordenadas), de modo que cualquiera con acceso pueda verificar que el
 * texto descifrado es el mismo que se firmó.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { clinicalRecord } from "@/config/koinonos.config";

const text = (max = 6000) => z.string().trim().max(max);

/** Evolución SOAP: Subjetivo, Objetivo, Análisis (Assessment) y Plan. */
export const SoapContent = z.object({
  subjective: text(),
  objective: text(),
  assessment: text(),
  plan: text(),
});

/** Evolución estructurada: motivo, intervención, respuesta, acuerdos y riesgo. */
export const StructuredContent = z.object({
  reason: text(),
  intervention: text(),
  response: text(),
  agreements: text(),
  riskAssessment: z.enum(["SIN_RIESGO", "BAJO", "MEDIO", "ALTO"]),
});

/** Informe psicométrico (resumen; los puntajes van en psychometric_tests). */
export const PsychometricReportContent = z.object({
  instrument: text(80),
  findings: text(),
  conclusions: text(),
  recommendations: text(),
});

/** Evolución individual dentro de la consulta grupal MEV (SMA). */
export const SmaIndividualContent = z.object({
  progress: text(3000),
  habitsReview: text(3000),
  agreements: text(3000),
  needsIndividualFollowUp: z.boolean(),
});

export const NoteInput = z.discriminatedUnion("format", [
  z.object({ format: z.literal("SOAP"), content: SoapContent }),
  z.object({ format: z.literal("STRUCTURED"), content: StructuredContent }),
  z.object({ format: z.literal("PSYCHOMETRIC_REPORT"), content: PsychometricReportContent }),
  z.object({ format: z.literal("SMA_INDIVIDUAL"), content: SmaIndividualContent }),
]);
export type NoteInput = z.infer<typeof NoteInput>;
export type NoteFormat = NoteInput["format"];

export const AddendumInput = z.object({ text: z.string().trim().min(5).max(clinicalRecord.noteMaxChars) });

/** JSON con claves ordenadas recursivamente: misma entrada, mismos bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function contentSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

/** Una evolución sin contenido no se firma. */
export function isSignable(n: NoteInput): boolean {
  const values = Object.values(n.content).filter((v) => typeof v === "string") as string[];
  const total = values.reduce((a, v) => a + v.trim().length, 0);
  return total >= 20 && total <= clinicalRecord.noteMaxChars;
}

export const noteAad = (patientId: string) => `clinical_notes.content_enc:${patientId}`;
export const addendumAad = (patientId: string) => `clinical_addenda.content_enc:${patientId}`;

export const formatLabel: Record<NoteFormat, string> = {
  SOAP: "Evolución SOAP",
  STRUCTURED: "Evolución estructurada",
  PSYCHOMETRIC_REPORT: "Informe psicométrico",
  SMA_INDIVIDUAL: "Evolución individual SMA",
};

export const fieldLabels: Record<string, string> = {
  subjective: "Subjetivo",
  objective: "Objetivo",
  assessment: "Análisis",
  plan: "Plan",
  reason: "Motivo",
  intervention: "Intervención",
  response: "Respuesta",
  agreements: "Acuerdos",
  riskAssessment: "Evaluación de riesgo",
  instrument: "Instrumento",
  findings: "Resultados",
  conclusions: "Conclusiones",
  recommendations: "Recomendaciones",
  progress: "Avance",
  habitsReview: "Revisión de hábitos",
  needsIndividualFollowUp: "Requiere seguimiento individual",
};
