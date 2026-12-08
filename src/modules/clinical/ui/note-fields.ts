/**
 * Definición de campos de cada formato de evolución, para los formularios.
 * Sin dependencias de Node: se usa en componentes de cliente.
 */
export type NoteFormat = "SOAP" | "STRUCTURED" | "PSYCHOMETRIC_REPORT" | "SMA_INDIVIDUAL";

export interface NoteField {
  key: string;
  label: string;
  kind: "text" | "short" | "risk" | "bool";
  hint?: string;
}

export const noteFormats: Record<NoteFormat, { label: string; fields: NoteField[] }> = {
  SOAP: {
    label: "Evolución SOAP",
    fields: [
      { key: "subjective", label: "Subjetivo", kind: "text", hint: "Lo que relata la persona: motivo, síntomas, contexto." },
      { key: "objective", label: "Objetivo", kind: "text", hint: "Observación clínica, examen mental, puntajes." },
      { key: "assessment", label: "Análisis", kind: "text", hint: "Formulación e hipótesis diagnóstica." },
      { key: "plan", label: "Plan", kind: "text", hint: "Indicaciones, tareas y próxima sesión." },
    ],
  },
  STRUCTURED: {
    label: "Evolución estructurada",
    fields: [
      { key: "reason", label: "Motivo de la sesión", kind: "text" },
      { key: "intervention", label: "Intervención", kind: "text" },
      { key: "response", label: "Respuesta de la persona", kind: "text" },
      { key: "agreements", label: "Acuerdos", kind: "text" },
      { key: "riskAssessment", label: "Evaluación de riesgo", kind: "risk" },
    ],
  },
  PSYCHOMETRIC_REPORT: {
    label: "Informe psicométrico",
    fields: [
      { key: "instrument", label: "Instrumento", kind: "short", hint: "ADOS-2, WISC-V, WAIS-IV, PAI u otro." },
      { key: "findings", label: "Resultados", kind: "text" },
      { key: "conclusions", label: "Conclusiones", kind: "text" },
      { key: "recommendations", label: "Recomendaciones", kind: "text" },
    ],
  },
  SMA_INDIVIDUAL: {
    label: "Evolución individual SMA",
    fields: [
      { key: "progress", label: "Avance", kind: "text" },
      { key: "habitsReview", label: "Revisión de hábitos", kind: "text" },
      { key: "agreements", label: "Acuerdos", kind: "text" },
      { key: "needsIndividualFollowUp", label: "Requiere seguimiento individual", kind: "bool" },
    ],
  },
};

export const riskOptions = [
  { value: "SIN_RIESGO", label: "Sin riesgo" },
  { value: "BAJO", label: "Bajo" },
  { value: "MEDIO", label: "Medio" },
  { value: "ALTO", label: "Alto" },
] as const;

export function emptyContent(format: NoteFormat): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const f of noteFormats[format].fields) out[f.key] = f.kind === "bool" ? false : f.kind === "risk" ? "SIN_RIESGO" : "";
  return out;
}

export const fieldLabel = (key: string): string => {
  for (const f of Object.values(noteFormats)) {
    const hit = f.fields.find((x) => x.key === key);
    if (hit) return hit.label;
  }
  return key;
};
