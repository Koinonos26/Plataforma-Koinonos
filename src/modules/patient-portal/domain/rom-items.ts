/**
 * Enunciados de los cuestionarios ROM.
 *
 * PHQ-9 y GAD-7: traducción al español de dominio público (Pfizer, sin
 * licencia requerida). [VERIFICAR con el Director Médico la versión validada
 * en Chile que se usará; reemplazar aquí si difiere.]
 * BAT-12: el texto oficial en español debe obtenerse de los autores
 * (burnoutassessmenttool.be); aquí se dejan los enunciados de referencia
 * para revisión. [REQUIERE texto oficial autorizado antes de producción.]
 */
export const freqOptions = [
  { value: 0, label: "Nunca" },
  { value: 1, label: "Varios días" },
  { value: 2, label: "Más de la mitad de los días" },
  { value: 3, label: "Casi todos los días" },
] as const;

export const batOptions = [
  { value: 1, label: "Nunca" },
  { value: 2, label: "Rara vez" },
  { value: 3, label: "A veces" },
  { value: 4, label: "A menudo" },
  { value: 5, label: "Siempre" },
] as const;

export const romItems = {
  PHQ9: {
    title: "Cuestionario de ánimo (PHQ-9)",
    stem: "Durante las últimas 2 semanas, ¿con qué frecuencia te han molestado los siguientes problemas?",
    options: freqOptions,
    items: [
      "Poco interés o placer en hacer cosas",
      "Sentirse desanimado(a), deprimido(a) o sin esperanza",
      "Dificultad para quedarse o permanecer dormido(a), o dormir demasiado",
      "Sentirse cansado(a) o con poca energía",
      "Sin apetito o comer en exceso",
      "Sentirse mal con uno mismo, o que es un fracaso, o que ha quedado mal con uno mismo o con la familia",
      "Dificultad para concentrarse en cosas como leer el diario o ver televisión",
      "Moverse o hablar tan lento que otras personas lo podrían notar, o lo contrario: estar tan inquieto(a) que se ha movido mucho más de lo normal",
      "Pensamientos de que estaría mejor muerto(a) o de hacerse daño de alguna manera",
    ],
  },
  GAD7: {
    title: "Cuestionario de ansiedad (GAD-7)",
    stem: "Durante las últimas 2 semanas, ¿con qué frecuencia te han molestado los siguientes problemas?",
    options: freqOptions,
    items: [
      "Sentirse nervioso(a), ansioso(a) o con los nervios de punta",
      "No poder dejar de preocuparse o no poder controlar la preocupación",
      "Preocuparse demasiado por diferentes cosas",
      "Dificultad para relajarse",
      "Estar tan inquieto(a) que es difícil permanecer sentado(a)",
      "Molestarse o ponerse irritable fácilmente",
      "Sentir miedo como si algo terrible pudiera pasar",
    ],
  },
  BAT12: {
    title: "Cuestionario de desgaste laboral (BAT-12)",
    stem: "Las siguientes frases se refieren a tu trabajo. Indica con qué frecuencia te ocurre cada una.",
    options: batOptions,
    items: [
      "En el trabajo me siento mentalmente agotado(a)",
      "Después de un día de trabajo me cuesta recuperar mi energía",
      "En el trabajo me siento físicamente agotado(a)",
      "Me cuesta encontrar entusiasmo por mi trabajo",
      "Siento un fuerte rechazo hacia mi trabajo",
      "Soy cínico(a) sobre lo que mi trabajo significa para otros",
      "En el trabajo me cuesta mantenerme concentrado(a)",
      "Cuando trabajo me cuesta pensar con claridad",
      "Cometo errores en el trabajo porque tengo la mente en otras cosas",
      "En el trabajo me siento incapaz de controlar mis emociones",
      "No me reconozco en la forma en que reacciono emocionalmente en el trabajo",
      "En el trabajo puedo reaccionar de manera exagerada sin quererlo",
    ],
  },
} as const;
