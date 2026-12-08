/**
 * Tamizaje KOINONOS v2: adultos (19 preguntas base, hasta 23 con las
 * condicionales) e infantojuvenil (parte del cuidador y, desde los 10 años,
 * parte del niño, niña o adolescente).
 *
 * Los ítems con puntaje provienen de instrumentos breves validados (PHQ-4,
 * ASQ, AUDIT-C, PSC-17, PSC-17-Y, CRAFFT 2.1). Su texto solo se adapta en el
 * trato (tú), porque cambiar el contenido invalida el punto de corte. Las
 * preguntas de derivación no tienen puntaje.
 *
 * Pendiente antes de producción: revisión del Director Médico; texto oficial
 * en español del CRAFFT 2.1 y del PSC-17-Y (aquí van traducciones de trabajo,
 * marcadas como tales) y condiciones de uso digital de cada instrumento.
 */
export const TRIAGE_ENGINE_VERSION = "triage-2.0.0";

type Opt<V> = readonly { value: V; label: string }[];

/* ------------------------------------------------------------------------ */
/* Frases de transición (la calidez va aquí, no dentro de los ítems)        */
/* ------------------------------------------------------------------------ */

export const transitions = {
  start: "Gracias por darte este tiempo. Son preguntas breves, toman unos 6 minutos y tus respuestas son confidenciales.",
  feelings: "Empecemos por cómo has estado últimamente.",
  impact: "Ahora queremos saber cuánto pesa esto en tu día a día.",
  safety: "Las siguientes preguntas son directas. Se las hacemos a todas las personas que consultan, porque nos ayudan a cuidarte.",
  substances: "No hay respuestas correctas ni incorrectas. Esto nos sirve para recomendarte el plan adecuado.",
  body: "Ya casi terminamos. El cuerpo y el descanso también influyen en cómo te sientes.",
  treatments: "Por último, cuéntanos si has tenido tratamiento antes.",
  caregiverStart: "Gracias por buscar apoyo para tu hijo o hija. Primero responderás tú; si tiene 10 años o más, al final le pediremos que responda una parte breve.",
  caregiverSafety: "Estas preguntas son directas. Se las hacemos a todas las familias que consultan.",
  youthHandover: "Ahora le toca a tu hijo o hija. Entrégale el dispositivo y dale un espacio para responder con tranquilidad.",
  youthStart: "Estas preguntas son sobre ti. Tus respuestas las ve solo el equipo de salud, salvo que tu seguridad esté en riesgo.",
  youthSafety: "Algunas preguntas son directas. Se las hacemos a todos los chicos y chicas que consultan.",
  youthSubstances: "No hay respuestas correctas. Lo que nos cuentes nos ayuda a acompañarte mejor.",
} as const;

/* ------------------------------------------------------------------------ */
/* 1. Inicio                                                                */
/* ------------------------------------------------------------------------ */

export const consultantTypeOptions = [
  { value: "ADULT", label: "Para mí (18 años o más)" },
  { value: "MINOR_UNDER_18", label: "Para un niño, niña o adolescente" },
  { value: "COUPLE_FAMILY", label: "Para mi pareja o mi familia (terapia en conjunto)" },
] as const;

/* ------------------------------------------------------------------------ */
/* 2. PHQ-4 (Kroenke et al., 2009) y 3. ítem funcional del PHQ-9            */
/* ------------------------------------------------------------------------ */

export const phq4Stem = "Durante las últimas 2 semanas, ¿con qué frecuencia te han molestado los siguientes problemas?";

/** Orden estándar: 1–2 ansiedad (GAD-2), 3–4 depresión (PHQ-2). */
export const phq4Items = [
  "Sentirte nervioso(a), ansioso(a) o con los nervios de punta",
  "No poder dejar de preocuparte o no poder controlar la preocupación",
  "Poco interés o placer en hacer las cosas",
  "Sentirte desanimado(a), deprimido(a) o sin esperanza",
] as const;

export const phq4Options = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "Varios días" },
  { value: 2, label: "Más de la mitad de los días" },
  { value: 3, label: "Casi todos los días" },
] as const;

export const functionalText =
  "Si marcaste alguno de estos problemas, ¿qué tan difícil te han hecho trabajar, ocuparte de las cosas de la casa o llevarte bien con otras personas?";

export const functionalOptions = [
  { value: 0, label: "Nada difícil" },
  { value: 1, label: "Algo difícil" },
  { value: 2, label: "Muy difícil" },
  { value: 3, label: "Extremadamente difícil" },
] as const;

/* ------------------------------------------------------------------------ */
/* 4. Seguridad: ASQ (Horowitz et al., 2012; español: Rodante et al., 2023) */
/* ------------------------------------------------------------------------ */

export const asqItems = {
  wishDead: "En las últimas semanas, ¿has deseado estar muerto o muerta?",
  betterOffDead: "En las últimas semanas, ¿has sentido que tú o tu familia estarían mejor si estuvieras muerto o muerta?",
  thoughtsLastWeek: "En la última semana, ¿has pensado en suicidarte?",
  pastAttempt: "¿Alguna vez has intentado suicidarte?",
} as const;
export const asqAcuteText = "¿Estás pensando en suicidarte en este momento?";

export const psychosisText = "En las últimas semanas, ¿has visto u oído cosas que otras personas no perciben?";
export const withdrawalText =
  "En los últimos días, ¿dejaste de beber alcohol o de tomar tranquilizantes (como clonazepam o alprazolam) y ahora tienes temblores, mucho sudor, confusión o convulsiones?";

export const violenceText = "¿Hay violencia física o sexual en tu familia?";
export const violenceOptions = [
  { value: "NO", label: "No" },
  { value: "YES", label: "Sí" },
  { value: "DECLINE", label: "Prefiero no responder" },
] as const;
export const violenceMinorText = "¿Hay un niño, niña o adolescente involucrado?";

export const protectiveOrderText = "¿Existe hoy una medida cautelar o de protección entre miembros de tu familia?";
export const protectiveOrderOptions = [
  { value: "NO", label: "No" },
  { value: "YES", label: "Sí" },
  { value: "UNKNOWN", label: "No sé" },
] as const;

/* ------------------------------------------------------------------------ */
/* 5. Alcohol y otras sustancias: AUDIT-C (versión MINSAL)                  */
/* ------------------------------------------------------------------------ */

export const auditFrequencyText = "¿Con qué frecuencia tomas alguna bebida alcohólica?";
export const auditFrequencyOptions = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "1 vez al mes o menos" },
  { value: 2, label: "2 a 4 veces al mes" },
  { value: 3, label: "2 a 3 veces a la semana" },
  { value: 4, label: "4 o más veces a la semana" },
] as const;

export const auditQuantityText =
  "Un trago es una lata de cerveza, una copa de vino o un corto de licor. En un día en que tomas alcohol, ¿cuántos tragos sueles tomar?";
export const auditQuantityOptions = [
  { value: 0, label: "1 o 2" },
  { value: 1, label: "3 o 4" },
  { value: 2, label: "5 o 6" },
  { value: 3, label: "7 a 9" },
  { value: 4, label: "10 o más" },
] as const;

export const auditBingeText = "¿Con qué frecuencia tomas 5 o más tragos en un mismo día?";
export const auditBingeOptions = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "Menos de una vez al mes" },
  { value: 2, label: "Mensualmente" },
  { value: 3, label: "Semanalmente" },
  { value: 4, label: "A diario o casi a diario" },
] as const;

export const drugsText =
  "En el último año, ¿cuántas veces consumiste marihuana u otra droga, o usaste un medicamento de una forma distinta a como te lo recetaron?";
export const drugsOptions = [
  { value: "NONE", label: "Ninguna" },
  { value: "ANY", label: "Una o más veces" },
] as const;

export const compulsiveText = "¿Sientes que perdiste el control sobre alguna de estas conductas? Marca todas las que correspondan.";
export const compulsiveTypeOptions = [
  { value: "GAMBLING", label: "Apuestas" },
  { value: "VIDEOGAMES", label: "Videojuegos" },
  { value: "PORNOGRAPHY", label: "Pornografía" },
  { value: "BINGE_EATING", label: "Atracones de comida" },
] as const;

/* ------------------------------------------------------------------------ */
/* 6. Descanso y salud física · 7. Tratamientos anteriores                   */
/* ------------------------------------------------------------------------ */

export const sleepMetabolicText = "¿Cómo están tu sueño y tu salud física (peso, presión arterial, azúcar en la sangre)?";
export const metabolicSleepOptions = [
  { value: 0, label: "Duermo bien y no tengo esos problemas" },
  { value: 1, label: "Algunas noches duermo mal" },
  { value: 2, label: "Duermo mal casi siempre, o tengo diabetes, presión alta u obesidad diagnosticadas" },
  { value: 3, label: "Duermo mal casi siempre y además tengo alguno de esos diagnósticos" },
] as const;

export const medicationText = "¿Tomas o has tomado medicamentos recetados por un psiquiatra?";
export const medicationOptions = [
  { value: "NONE", label: "No" },
  { value: "PAST", label: "Sí, en el pasado" },
  { value: "CURRENT", label: "Sí, actualmente" },
] as const;

export const psychometryText = "¿Buscas una evaluación para confirmar o descartar una condición, como autismo (TEA) o déficit atencional (TDAH)?";
export const psychometryOptions = [
  { value: "NONE", label: "No" },
  { value: "TEA", label: "Sí, TEA" },
  { value: "TDAH", label: "Sí, TDAH" },
  { value: "LEARNING", label: "Sí, dificultades de aprendizaje" },
  { value: "OTHER", label: "Sí, otra evaluación" },
] as const;

/* ------------------------------------------------------------------------ */
/* Infantojuvenil: parte del cuidador                                        */
/* ------------------------------------------------------------------------ */

export const childAgeText = "¿Qué edad tiene tu hijo o hija? (años cumplidos)";
export const schoolCodeText = "Si el colegio te dio un código de derivación, escríbelo aquí. Si no tienes uno, puedes seguir.";

export const psc17Stem = "Marca la opción que mejor describe a tu hijo o hija.";
/** PSC-17 para padres, formulario en español (Jellinek & Murphy). I = 0–4, A = 5–9, E = 10–16. */
export const psc17Items = [
  "Se siente triste, infeliz",
  "Se siente sin esperanzas",
  "Se siente mal de sí mismo(a)",
  "Se preocupa mucho",
  "Parece divertirse menos",
  "Es inquieto(a), incapaz de sentarse tranquilo(a)",
  "Sueña despierto demasiado",
  "Se distrae fácilmente",
  "Tiene problemas para concentrarse",
  "Es muy activo(a), tiene mucha energía",
  "Pelea con otros niños",
  "No obedece las reglas",
  "No comprende los sentimientos de otros",
  "Molesta o se burla de otros",
  "Culpa a otros por sus problemas",
  "Se niega a compartir",
  "Toma cosas que no le pertenecen",
] as const;
export const psc17Options = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "Algunas veces" },
  { value: 2, label: "Frecuentemente" },
] as const;

export const pscImpactText = "¿Cuánto le dificulta esto en el colegio, en la casa o con sus amigos?";
export const pscImpactOptions = [
  { value: 0, label: "Nada" },
  { value: 1, label: "Un poco" },
  { value: 2, label: "Bastante" },
  { value: 3, label: "Mucho" },
] as const;

export const childSelfHarmText = "En las últimas semanas, ¿tu hijo o hija ha dicho que quiere morir o hacerse daño, o lo has visto hacerse daño?";
export const childViolenceText = "¿Sabes o sospechas que tu hijo o hija ha vivido violencia física o sexual, dentro o fuera de la familia?";
export const childBullyingText = "¿Tu hijo o hija ha sufrido acoso o burlas repetidas en el colegio o por redes sociales?";
export const yesNoUnknownOptions = [
  { value: "NO", label: "No" },
  { value: "YES", label: "Sí" },
  { value: "UNKNOWN", label: "No sé" },
] as const;

export const childMedicationText = "¿Tu hijo o hija toma o ha tomado medicamentos recetados por un psiquiatra o neurólogo?";
export const childDirectPsychiatryText = "Busco una hora directa con psiquiatría infantojuvenil";

export const childSleepText = "¿Cómo duerme tu hijo o hija?";
export const childSleepOptions = [
  { value: 0, label: "Duerme bien" },
  { value: 1, label: "Algunas noches duerme mal" },
  { value: 2, label: "Duerme mal casi siempre" },
] as const;

/* ------------------------------------------------------------------------ */
/* Infantojuvenil: parte del niño, niña o adolescente                        */
/* ------------------------------------------------------------------------ */

export const youthAssentText = "Leí que mis respuestas las ve el equipo de salud y quiero responder.";

export const psc17yStem = "Marca lo que mejor te describe.";
/**
 * PSC-17-Y (Piqueras et al., 2021). TRADUCCIÓN DE TRABAJO: reemplazar por el
 * texto del formulario oficial en español antes de producción.
 */
export const psc17yItems = [
  "Te sientes triste, infeliz",
  "Te sientes sin esperanzas",
  "Te sientes mal contigo mismo(a)",
  "Te preocupas mucho",
  "Te diviertes menos que antes",
  "Eres inquieto(a), te cuesta quedarte sentado(a)",
  "Sueñas despierto(a) demasiado",
  "Te distraes fácilmente",
  "Tienes problemas para concentrarte",
  "Eres muy activo(a), tienes mucha energía",
  "Peleas con otros",
  "No obedeces las reglas",
  "No entiendes los sentimientos de otros",
  "Molestas o te burlas de otros",
  "Culpas a otros por tus problemas",
  "Te niegas a compartir",
  "Tomas cosas que no te pertenecen",
] as const;
export const psc17yOptions = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "A veces" },
  { value: 2, label: "Seguido" },
] as const;

/**
 * CRAFFT 2.1 (Knight et al., 2002; español: Rial et al., 2019).
 * TRADUCCIÓN DE TRABAJO: reemplazar por el texto oficial de crafft.org.
 */
export const crafftPartAStem = "Durante los últimos 12 meses, ¿cuántos días...";
export const crafftPartA = {
  alcoholDays: "...tomaste más que unos sorbos de cerveza, vino o cualquier bebida con alcohol?",
  cannabisDays: "...consumiste marihuana (fumada, vapeada, en comestibles o en aceite) o marihuana sintética?",
  otherDays: "...usaste cualquier otra cosa para drogarte (otras drogas, pastillas, medicamentos con o sin receta, o cosas que se aspiran, inhalan, vapean o inyectan)?",
} as const;
export const crafftPartB = {
  car: "¿Alguna vez has viajado en un auto manejado por alguien (incluyéndote a ti) que estaba drogado o había tomado alcohol o drogas?",
  relax: "¿Alguna vez tomas alcohol o consumes drogas para relajarte, sentirte mejor contigo mismo(a) o encajar en un grupo?",
  alone: "¿Alguna vez tomas alcohol o consumes drogas cuando estás solo(a)?",
  forget: "¿Alguna vez olvidas cosas que hiciste mientras tomabas alcohol o consumías drogas?",
  friends: "¿Tu familia o tus amigos te han dicho alguna vez que deberías tomar o consumir menos?",
  trouble: "¿Alguna vez te has metido en problemas mientras tomabas alcohol o consumías drogas?",
} as const;

export const yesNoOptions = [
  { value: "no", label: "No" },
  { value: "yes", label: "Sí" },
] as const satisfies Opt<string>;
