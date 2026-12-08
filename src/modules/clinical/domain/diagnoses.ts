/**
 * Diagnósticos con CIE-10 (OMS) o DSM-5-TR.
 *
 * El DSM-5-TR usa en Chile y EE. UU. los códigos de la CIE-10-MC, que tienen
 * la misma forma que la CIE-10 (letra, dos dígitos y subcategoría opcional),
 * por eso comparten la validación. El catálogo es un apoyo de búsqueda; se
 * acepta cualquier código con forma válida.
 */
import { z } from "zod";

export const Icd10Code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, "Código CIE-10 no válido (ej.: F32.1)");

export const DiagnosisInput = z.object({
  system: z.enum(["ICD10", "DSM5TR"]),
  code: Icd10Code,
  label: z.string().trim().min(3).max(200),
  isPrimary: z.boolean().default(false),
});
export type DiagnosisInput = z.infer<typeof DiagnosisInput>;

export const diagnosisAad = (patientId: string) => `diagnoses.label_enc:${patientId}`;

/** Códigos frecuentes en salud mental (CIE-10, capítulo V y factores Z). */
export const icd10Common: { code: string; label: string }[] = [
  { code: "F10.2", label: "Trastornos mentales y del comportamiento debidos al uso de alcohol: síndrome de dependencia" },
  { code: "F12.2", label: "Trastornos debidos al uso de cannabinoides: síndrome de dependencia" },
  { code: "F14.2", label: "Trastornos debidos al uso de cocaína: síndrome de dependencia" },
  { code: "F20.0", label: "Esquizofrenia paranoide" },
  { code: "F31.9", label: "Trastorno afectivo bipolar, no especificado" },
  { code: "F32.0", label: "Episodio depresivo leve" },
  { code: "F32.1", label: "Episodio depresivo moderado" },
  { code: "F32.2", label: "Episodio depresivo grave sin síntomas psicóticos" },
  { code: "F33.1", label: "Trastorno depresivo recurrente, episodio actual moderado" },
  { code: "F34.1", label: "Distimia" },
  { code: "F40.1", label: "Fobias sociales" },
  { code: "F41.0", label: "Trastorno de pánico" },
  { code: "F41.1", label: "Trastorno de ansiedad generalizada" },
  { code: "F41.2", label: "Trastorno mixto de ansiedad y depresión" },
  { code: "F42.2", label: "Trastorno obsesivo-compulsivo con pensamientos y actos mixtos" },
  { code: "F43.0", label: "Reacción a estrés agudo" },
  { code: "F43.1", label: "Trastorno de estrés postraumático" },
  { code: "F43.2", label: "Trastornos de adaptación" },
  { code: "F50.2", label: "Bulimia nerviosa" },
  { code: "F51.0", label: "Insomnio no orgánico" },
  { code: "F60.3", label: "Trastorno de inestabilidad emocional de la personalidad" },
  { code: "F63.0", label: "Juego patológico" },
  { code: "F84.0", label: "Autismo en la niñez" },
  { code: "F90.0", label: "Perturbación de la actividad y de la atención" },
  { code: "F91.3", label: "Trastorno opositor desafiante" },
  { code: "F93.0", label: "Trastorno de ansiedad de separación en la niñez" },
  { code: "Z56.3", label: "Problemas relacionados con horario de trabajo estresante" },
  { code: "Z63.0", label: "Problemas en la relación entre esposos o pareja" },
  { code: "Z73.0", label: "Problemas relacionados con la enfermedad consuntiva (agotamiento)" },
];

export function searchIcd10(q: string, limit = 8): { code: string; label: string }[] {
  const n = q.trim().toLowerCase();
  if (!n) return [];
  const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const nq = norm(n);
  return icd10Common.filter((d) => d.code.toLowerCase().startsWith(n) || norm(d.label).includes(nq)).slice(0, limit);
}
