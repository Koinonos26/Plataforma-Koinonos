/**
 * Cuestionario de triaje (12 ítems, ~5 minutos).
 *
 * Los textos son la versión 1.0 para revisión clínica del Director Médico.
 * PHQ-4 (q6) usa la redacción estándar en español (Kroenke et al., 2009);
 * los demás ítems son de cribado propio de KOINONOS, no instrumentos validados.
 */
export const TRIAGE_ENGINE_VERSION = "triage-1.0.0";

export const phq4Stem = "Durante las últimas 2 semanas, ¿con qué frecuencia te han molestado los siguientes problemas?";

export const phq4Items = [
  "Sentirse nervioso(a), ansioso(a) o con los nervios de punta",
  "No poder dejar de preocuparse o no poder controlar la preocupación",
  "Poco interés o placer en hacer las cosas",
  "Sentirse desanimado(a), deprimido(a) o sin esperanza",
] as const;

export const phq4Options = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "Varios días" },
  { value: 2, label: "Más de la mitad de los días" },
  { value: 3, label: "Casi todos los días" },
] as const;

export const consultantTypeOptions = [
  { value: "ADULT", label: "Para mí (18 años o más)" },
  { value: "MINOR_UNDER_18", label: "Para un niño, niña o adolescente (menor de 18)" },
  { value: "COUPLE_FAMILY", label: "Para mi pareja o familia" },
] as const;

export const functionalImpactOptions = [
  { value: 0, label: "No me dificulta" },
  { value: 1, label: "Me dificulta un poco" },
  { value: 2, label: "Me dificulta bastante" },
  { value: 3, label: "Me impide hacer mis actividades" },
] as const;

export const medicationOptions = [
  { value: "NONE", label: "No" },
  { value: "PAST", label: "Sí, en el pasado" },
  { value: "CURRENT", label: "Sí, actualmente" },
] as const;

export const substanceOptions = [
  { value: "NONE", label: "No consumo, o consumo ocasional sin problemas" },
  { value: "MILD", label: "Me preocupa un poco mi consumo" },
  { value: "SEVERE", label: "Siento que perdí el control de mi consumo" },
] as const;

export const compulsiveTypeOptions = [
  { value: "GAMBLING", label: "Apuestas" },
  { value: "VIDEOGAMES", label: "Videojuegos" },
  { value: "PORNOGRAPHY", label: "Pornografía" },
  { value: "BINGE_EATING", label: "Atracones de comida" },
] as const;

export const psychometryOptions = [
  { value: "NONE", label: "No" },
  { value: "TEA", label: "Sí, sospecha de autismo (TEA)" },
  { value: "TDAH", label: "Sí, sospecha de déficit atencional (TDAH)" },
  { value: "LEARNING", label: "Sí, dificultades de aprendizaje" },
  { value: "OTHER", label: "Sí, otra evaluación psicológica" },
] as const;

export const metabolicSleepOptions = [
  { value: 0, label: "Duermo bien y no tengo problemas de peso, presión o azúcar" },
  { value: 1, label: "Algunas noches duermo mal" },
  { value: 2, label: "Duermo mal casi siempre, o tengo un problema metabólico" },
  { value: 3, label: "Ambas cosas: sueño muy alterado y problema metabólico" },
] as const;

/** Enunciados (la UI los muestra en este orden; el motor evalúa por bloques). */
export const questionText = {
  q1: "¿Para quién busca ayuda?",
  q2: "Si tu colegio te entregó un código de derivación, ingrésalo (opcional).",
  q3: "En las últimas 48 horas, ¿has tenido un plan para quitarte la vida, o has visto u oído cosas que otras personas no perciben?",
  q4: "¿Dejaste de beber alcohol o de tomar tranquilizantes (benzodiacepinas) en los últimos días y tienes temblores, sudoración intensa, confusión o convulsiones?",
  q5: "¿Hay violencia física o sexual en la familia, o existe una medida cautelar vigente?",
  q6: phq4Stem,
  q7: "¿Cuánto te dificulta esto trabajar, estudiar o llevar tu casa?",
  q8: "¿Tomas o has tomado medicamentos indicados por psiquiatra?",
  q9: "¿Cómo describirías tu consumo de alcohol u otras sustancias?",
  q10: "¿Sientes que perdiste el control con alguna de estas conductas?",
  q11: "¿Buscas una evaluación psicológica o psicométrica (por ejemplo, TEA o TDAH)?",
  q12: "¿Cómo están tu sueño y tu salud metabólica (peso, presión, azúcar)?",
} as const;
