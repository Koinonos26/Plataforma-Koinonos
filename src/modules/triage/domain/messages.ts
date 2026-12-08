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
