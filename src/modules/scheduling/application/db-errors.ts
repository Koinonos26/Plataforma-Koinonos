/**
 * Las funciones SQL de agenda, SMA y cobro levantan excepciones con un código
 * al inicio del mensaje (BOOK_NO_CREDITS, NO_SHOW_TOO_EARLY, SMA_FULL...).
 * Este módulo las rescata del error de Prisma/pg y las traduce a texto para
 * la persona usuaria.
 */
const CODE = /\b((?:BOOK|APPT|NO_SHOW|SMA|SETTLE|BOLETA|RING_FENCE|AVAILABILITY|ARCOP|CONSENT)_[A-Z_]+|RING_FENCE)\b/;

export class AgendaError extends Error {
  constructor(readonly code: string, readonly userMessage: string = agendaMessages[code] ?? "No fue posible completar la acción.") {
    super(code);
  }
}

export const agendaMessages: Record<string, string> = {
  BOOK_FORBIDDEN: "No tienes permiso para reservar esta hora.",
  BOOK_USE_SMA: "Las sesiones grupales se reservan desde la lista de sesiones grupales.",
  BOOK_TIME_INVALID: "El horario elegido no es válido.",
  BOOK_PRACTITIONER_INVALID: "El profesional no está disponible.",
  BOOK_PATIENT_INVALID: "No encontramos a la persona paciente.",
  BOOK_PRACTITIONER_NO_MINORS: "Este profesional no atiende a niños, niñas ni adolescentes.",
  BOOK_PLAN_NOT_ACTIVE: "Tu plan no está activo.",
  BOOK_PLAN_EXPIRED: "La fecha elegida está fuera de la vigencia de tu plan.",
  BOOK_NO_CREDITS: "Tu plan no tiene sesiones disponibles de este tipo.",
  BOOK_NO_AVAILABILITY: "Ese horario ya no está disponible.",
  BOOK_RING_FENCE_REQUIRED: "Psiquiatría infanto-juvenil requiere un cupo asignado del mes.",
  BOOK_SLOT_TAKEN: "Alguien tomó esa hora recién o ya tienes otra atención a la misma hora. Elige otra.",
  APPT_NOT_FOUND: "No encontramos la cita.",
  APPT_NOT_CANCELLABLE: "Esta cita ya no se puede cancelar.",
  APPT_NOT_OPEN: "La cita ya fue cerrada.",
  APPT_NOT_IN_PROGRESS: "La atención no está en curso.",
  APPT_OUTSIDE_WINDOW: "La atención solo puede iniciarse desde 15 minutos antes de su horario.",
  NO_SHOW_TOO_EARLY: "La inasistencia se registra después de 15 minutos de espera.",
  SMA_NOT_FOUND: "No encontramos la sesión grupal.",
  SMA_FORBIDDEN: "No tienes permiso sobre esta sesión grupal.",
  SMA_CLOSED: "La sesión grupal ya está cerrada o comenzó.",
  SMA_FULL: "La sesión grupal no tiene cupos.",
  SMA_ADULTS_ONLY: "La consulta grupal de medicina del estilo de vida es solo para personas adultas.",
  SMA_NOT_STARTED: "La sesión grupal aún no comienza.",
  SMA_ATTENDANCE_PENDING: "Registra la asistencia de todas las personas antes de cerrar.",
  SMA_NOTES_PENDING: "Falta firmar la evolución individual de algún asistente.",
  SMA_PARTICIPANT_NOT_FOUND: "La persona no está inscrita en esta sesión.",
  SETTLE_FORBIDDEN: "No es posible liquidar esta atención.",
  SETTLE_NOT_BILLABLE: "La atención no es liquidable.",
  BOLETA_SESSION_NOT_COMPLETED: "La boleta se emite cuando la sesión está realizada.",
  AVAILABILITY_HAS_APPOINTMENTS: "El bloque tiene citas agendadas. Cancélalas o reprograma antes de modificarlo.",
  AVAILABILITY_OVERLAP: "El bloque se cruza con otro bloque tuyo.",
  RING_FENCE_FULL: "No quedan cupos de Psiquiatría infanto-juvenil este mes.",
  RING_FENCE_PARTITION_FULL: "La categoría de cupos está completa este mes.",
  RING_FENCE_INTERNAL_REF: "La derivación interna requiere 2 sesiones previas y un resumen de derivación firmado.",
  CONSENT_REQUIRED: "Falta el consentimiento informado firmado.",
};

/** Traduce un error de la base a AgendaError si trae un código conocido; si no, lo devuelve tal cual. */
export function fromDbError(e: unknown): unknown {
  if (e instanceof AgendaError) return e;
  const text = e instanceof Error ? `${e.message} ${JSON.stringify((e as { meta?: unknown }).meta ?? {})}` : String(e);
  if (/exclusion constraint "availability_no_overlap"|availability_no_overlap/.test(text)) return new AgendaError("AVAILABILITY_OVERLAP");
  const m = CODE.exec(text);
  return m ? new AgendaError(m[1]!) : e;
}

export async function mapDb<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw fromDbError(e);
  }
}
