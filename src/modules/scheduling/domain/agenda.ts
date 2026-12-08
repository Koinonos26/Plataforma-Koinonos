/**
 * Reglas puras de agenda: horas reservables, cancelación, inasistencia y SMA.
 * La base de datos vuelve a verificar todo (book_appointment, cancel_appointment,
 * mark_no_show); estas funciones sirven para mostrar al usuario lo que podrá hacer.
 */
import { z } from "zod";
import { groupMedicalVisitSMA, scheduling, type ServiceKind } from "@/config/koinonos.config";

const MIN = 60_000;
const HOUR = 60 * MIN;

export type Modality = "ONLINE" | "FLEX_BOX_SANTIAGO" | "SMA_GROUP" | "ON_SITE";
export interface Block { startsAt: Date; endsAt: Date; modality: Modality; serviceKinds: string[] }
export interface Busy { startsAt: Date; endsAt: Date }
export interface Slot { startsAt: Date; endsAt: Date; modality: Modality }

export const AvailabilityInput = z
  .object({
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    modality: z.enum(["ONLINE", "FLEX_BOX_SANTIAGO", "ON_SITE"]),
    serviceKinds: z.array(z.enum(["EXPLORATORY", "PSYCHOTHERAPY", "PSYCHIATRY", "PSYCHIATRY_IJ", "MEV_INDIVIDUAL", "PSYCHOMETRY", "COUPLE_THERAPY"])).min(1),
    isPublic: z.boolean().default(true),
  })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), { message: "El término debe ser posterior al inicio", path: ["endsAt"] })
  .refine((v) => Date.parse(v.endsAt) - Date.parse(v.startsAt) <= 14 * HOUR, { message: "Un bloque no puede durar más de 14 horas", path: ["endsAt"] });
export type AvailabilityInput = z.infer<typeof AvailabilityInput>;

export const sessionMinutes = (k: ServiceKind) => scheduling.sessionMinutes[k];

const overlaps = (a: Busy, b: Busy) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

/**
 * Divide los bloques en horas del largo de la prestación, quitando las que
 * chocan con citas activas o empiezan antes de la anticipación mínima.
 * Los inicios se alinean al minuto 0 o 30 para que la agenda sea legible.
 */
export function availableSlots(
  blocks: Block[],
  busy: Busy[],
  kind: ServiceKind,
  now: Date,
  opts: { minLeadHours?: number; horizonDays?: number } = {},
): Slot[] {
  const dur = sessionMinutes(kind) * MIN;
  const earliest = now.getTime() + (opts.minLeadHours ?? scheduling.minLeadHours) * HOUR;
  const latest = now.getTime() + (opts.horizonDays ?? scheduling.bookingHorizonDays) * 24 * HOUR;
  const out: Slot[] = [];
  for (const b of blocks) {
    if (!b.serviceKinds.includes(kind)) continue;
    let t = Math.ceil(b.startsAt.getTime() / (30 * MIN)) * 30 * MIN;
    for (; t + dur <= b.endsAt.getTime(); t += dur) {
      if (t < earliest || t > latest) continue;
      const s = { startsAt: new Date(t), endsAt: new Date(t + dur), modality: b.modality };
      if (!busy.some((x) => overlaps(x, s))) out.push(s);
    }
  }
  return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

export type CancelOutcome = "CANCELLED_BY_PATIENT" | "CANCELLED_LATE";

/** Lo que pasará si el paciente cancela ahora (para advertirle antes de confirmar). */
export function patientCancelOutcome(startsAt: Date, now: Date): CancelOutcome {
  return startsAt.getTime() - now.getTime() >= scheduling.noShow.lateCancellationHours * HOUR
    ? "CANCELLED_BY_PATIENT"
    : "CANCELLED_LATE";
}

/** Momento desde el que el profesional puede registrar la inasistencia. */
export function noShowAvailableAt(startsAt: Date): Date {
  return new Date(startsAt.getTime() + scheduling.noShow.waitMinutesBeforeMarking * MIN);
}

export function canStart(startsAt: Date, endsAt: Date, now: Date): boolean {
  return now.getTime() >= startsAt.getTime() - scheduling.startEarlyMinutes * MIN && now <= endsAt;
}

/** Estados que consumen el crédito del plan y se liquidan al especialista. */
export const billableStatuses = ["COMPLETED", "NO_SHOW", "CANCELLED_LATE"] as const;
export const activeStatuses = ["SCHEDULED", "CONFIRMED", "IN_PROGRESS"] as const;

export const statusLabel: Record<string, string> = {
  SCHEDULED: "Agendada",
  CONFIRMED: "Confirmada",
  IN_PROGRESS: "En curso",
  COMPLETED: "Realizada",
  NO_SHOW: "Inasistencia",
  CANCELLED_BY_PATIENT: "Cancelada por el paciente",
  CANCELLED_LATE: "Cancelada con menos de 24 h",
  CANCELLED_BY_PROVIDER: "Cancelada por el profesional",
};

export const kindLabel: Record<string, string> = {
  EXPLORATORY: "Sesión exploratoria",
  PSYCHOTHERAPY: "Psicoterapia",
  PSYCHIATRY: "Psiquiatría",
  PSYCHIATRY_IJ: "Psiquiatría infanto-juvenil",
  MEV_INDIVIDUAL: "Medicina del estilo de vida",
  MEV_GROUP_SMA: "MEV grupal (SMA)",
  PSYCHOMETRY: "Evaluación psicométrica",
  COUPLE_THERAPY: "Terapia de pareja",
  TRIPARTITE_RTW: "Retorno al trabajo",
};

export const modalityLabel: Record<string, string> = {
  ONLINE: "En línea",
  FLEX_BOX_SANTIAGO: "Flex-Box Santiago",
  SMA_GROUP: "Sala grupal en línea",
  ON_SITE: "Presencial",
};

/* -------------------------------------------------------------------------- */
/* SMA: 60 minutos, 6 a 8 pacientes, 4 minutos de turno individual            */
/* -------------------------------------------------------------------------- */

export interface TurnState { patientId: string; turnStartedAt: Date | null; turnEndedAt: Date | null; attended: boolean | null }

/** Segundos restantes del turno de 4 min (negativo = turno excedido). */
export function turnRemainingSeconds(t: TurnState, now: Date): number | null {
  if (!t.turnStartedAt || t.turnEndedAt) return null;
  return groupMedicalVisitSMA.minutesPerPatient * 60 - Math.floor((now.getTime() - t.turnStartedAt.getTime()) / 1000);
}

/** Próximo participante sin turno, en el orden de la lista. */
export function nextTurn(list: TurnState[]): string | null {
  return list.find((t) => t.attended !== false && !t.turnStartedAt)?.patientId ?? null;
}

/** La SMA puede realizarse con el mínimo de inscritos; bajo el mínimo se reprograma. */
export function smaViability(enrolled: number): "OK" | "BELOW_MIN" | "FULL" {
  if (enrolled >= groupMedicalVisitSMA.maxPatients) return "FULL";
  return enrolled >= groupMedicalVisitSMA.minPatients ? "OK" : "BELOW_MIN";
}

export const SmaCreateInput = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  topic: z.string().trim().min(3).max(120),
});

/** Color del calendario según el tipo de atención. */
export function calendarTone(kind: string, smaSessionId?: string | null): "therapy" | "psychiatry" | "group" | "other" {
  if (smaSessionId || kind === "MEV_GROUP_SMA") return "group";
  if (kind === "PSYCHIATRY" || kind === "PSYCHIATRY_IJ" || kind === "MEV_INDIVIDUAL") return "psychiatry";
  if (kind === "PSYCHOTHERAPY" || kind === "EXPLORATORY" || kind === "COUPLE_THERAPY" || kind === "PSYCHOMETRY" || kind === "TRIPARTITE_RTW") return "therapy";
  return "other";
}

/** Estado visual de una cita en el calendario. */
export function calendarState(status: string): "open" | "done" | "missed" | "cancelled" {
  if (status === "COMPLETED") return "done";
  if (status === "NO_SHOW") return "missed";
  if (status.startsWith("CANCELLED")) return "cancelled";
  return "open";
}
