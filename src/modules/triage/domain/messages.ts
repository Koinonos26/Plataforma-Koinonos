/**
 * Textos de resultado del triaje, en lenguaje cercano y sin diagnóstico.
 * Revisión clínica pendiente del Director Médico antes de producción.
 */
import type { MessageCode, WellbeingLight } from "./engine";

export const lightCopy: Record<WellbeingLight, { label: string; text: string }> = {
  GREEN: {
    label: "Verde",
    text: "Tus respuestas muestran un malestar bajo. Una primera conversación puede ayudarte a cuidar lo que hoy funciona bien.",
  },
  YELLOW: {
    label: "Amarillo",
    text: "Hay señales de malestar que conviene atender pronto. Un plan breve puede marcar la diferencia.",
  },
  ORANGE: {
    label: "Naranjo",
    text: "Tu malestar es importante y está afectando tu día a día. Te recomendamos iniciar acompañamiento esta semana.",
  },
  RED: {
    label: "Rojo",
    text: "Tu malestar es alto. Te recomendamos un plan con evaluación psiquiátrica y seguimiento cercano.",
  },
};

export const messageCopy: Record<MessageCode, { title: string; text: string; tone: "info" | "warning" | "danger" }> = {
  VITAL_CONTAINMENT: {
    title: "No estás solo ni sola. Hablemos ahora.",
    text: "Lo que nos cuentas necesita atención inmediata, por eso no te ofrecemos agendar en línea. Llama ahora a una de estas líneas gratuitas, atendidas las 24 horas. Si estás en peligro, ve al servicio de urgencia más cercano o llama al 131 (SAMU).",
    tone: "danger",
  },
  SAFETY_REVIEW: {
    title: "Queremos conversar contigo antes de agendar",
    text: "Gracias por responder con sinceridad. Por lo que nos contaste, un profesional de nuestro equipo se pondrá en contacto contigo a la brevedad para conversar y ver juntos cómo empezar. Si en algún momento sientes que no puedes mantenerte a salvo, llama ahora a una de estas líneas gratuitas o ve al servicio de urgencia más cercano.",
    tone: "warning",
  },
  VIF_PROTECTED_ROUTE: {
    title: "Te proponemos una ruta individual protegida",
    text: "Cuando hay violencia o medidas cautelares, la terapia de pareja no es segura. Te ofrecemos atención individual con un equipo que conoce el protocolo de violencia intrafamiliar.",
    tone: "warning",
  },
  ART175_INTERNAL_ALERT: {
    title: "Protección de niños, niñas y adolescentes",
    text: "Nuestro equipo clínico revisará tu caso con prioridad. Cuando la ley lo exige (Art. 175 del Código Procesal Penal), los profesionales de salud deben informar a las autoridades.",
    tone: "warning",
  },
  ADDICTION_PROGRAM: {
    title: "Programa Libertad",
    text: "Para consumo de sustancias o conductas que se salieron de control, el Programa Libertad combina psicoterapia, psiquiatría y medicina del estilo de vida en atención 100 % individual.",
    tone: "info",
  },
  ALCOHOL_RISK: {
    title: "Tu consumo de alcohol",
    text: "Tus respuestas muestran un consumo de alcohol que conviene revisar. El Programa Libertad acompaña este tema con psicoterapia, psiquiatría y medicina del estilo de vida, en atención 100 % individual. También puedes elegir otro plan y conversarlo en la primera sesión.",
    tone: "info",
  },
  YOUTH_SUBSTANCE_HIGH: {
    title: "Consumo de alcohol u otras sustancias",
    text: "Las respuestas de tu hijo o hija sobre consumo sugieren que conviene una evaluación específica. Te proponemos el Programa Libertad o una evaluación con psiquiatría.",
    tone: "warning",
  },
  CHILD_EVALUATION: {
    title: "Una evaluación psicológica puede ayudar",
    text: "Las respuestas muestran señales que conviene mirar con un profesional. Una evaluación psicológica infantojuvenil permite entender qué está pasando y cómo apoyarlo en casa y en el colegio.",
    tone: "info",
  },
  UNDER_FOUR: {
    title: "Niños y niñas menores de 4 años",
    text: "A esta edad el cuestionario de síntomas no aplica. En la primera sesión un profesional conversará contigo sobre su desarrollo, su sueño y lo que te preocupa.",
    tone: "info",
  },
  YOUTH_PART_PENDING: {
    title: "Falta la parte de tu hijo o hija",
    text: "Como tiene 10 años o más, en la primera atención un profesional le hará unas preguntas breves a solas sobre cómo se siente y su seguridad.",
    tone: "info",
  },
  BULLYING_SUPPORT: {
    title: "Acoso escolar o en redes",
    text: "Lo tendremos presente en la evaluación. Si el colegio trabaja con KOINONOS, podemos coordinar con su equipo, siempre con tu autorización.",
    tone: "info",
  },
  PSYCHOMETRY_FIRST: {
    title: "Evaluación psicométrica primero",
    text: "El Pack Psicodiagnóstico incluye 4 sesiones de evaluación antes de la consulta psiquiátrica, para que el especialista tenga toda la información en su primera cita.",
    tone: "info",
  },
  CHILD_PSYCHIATRY_EDUCATIONAL: {
    title: "¿Busca psiquiatría infanto-juvenil?",
    text: "Tu hijo o hija puede comenzar esta misma semana con el psicodiagnóstico. Así, cuando llegue al psiquiatra infanto-juvenil, el especialista tendrá las pruebas completas y podrá entregarte un plan definitivo desde la primera cita.",
    tone: "info",
  },
  MEV_FOCUS: {
    title: "Sueño y salud metabólica",
    text: "Tus respuestas sugieren que el sueño o la salud metabólica influyen en cómo te sientes. Los planes con Medicina del Estilo de Vida trabajan estos hábitos junto con la psicoterapia.",
    tone: "info",
  },
  MEDICATION_PSYCHIATRY: {
    title: "Continuidad con psiquiatría",
    text: "Como hoy tomas medicamentos indicados por psiquiatra, te sugerimos planes que incluyen control psiquiátrico.",
    tone: "info",
  },
  SUBSTANCE_MILD_WATCH: {
    title: "Consumo de sustancias",
    text: "Conversaremos sobre tu consumo en la primera sesión para decidir juntos si conviene un apoyo específico.",
    tone: "info",
  },
  SCHOOL_REFERRAL: {
    title: "Derivación escolar recibida",
    text: "Registramos el código de tu colegio para coordinar la derivación. El colegio no tiene acceso a tus respuestas.",
    tone: "info",
  },
};
