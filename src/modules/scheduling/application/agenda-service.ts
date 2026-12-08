/**
 * Agenda: disponibilidad autogestionada, reservas, cancelación, inasistencia,
 * inicio y cierre de atenciones. Toda transición pasa por las funciones SQL
 * (book_appointment, cancel_appointment, mark_no_show, start_appointment,
 * complete_appointment), que vuelven a verificar quién llama.
 */
import { randomUUID } from "node:crypto";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import type { Prisma } from "@/generated/prisma/client";
import { scheduling, telemedicine, type ServiceKind } from "@/config/koinonos.config";
import { appendAudit } from "@/modules/audit/application/append";
import { practitionerFor } from "@/modules/clinical/application/chart-service";
import { practitionerDirectory } from "@/modules/clinical/application/directory";
import { settleAppointment } from "@/modules/retention/application/settlement";
import { joinWindow } from "@/modules/telemedicine/domain/quality";
import {
  AvailabilityInput, availableSlots, noShowAvailableAt, patientCancelOutcome, sessionMinutes,
  type Busy, type Modality, type Slot,
} from "../domain/agenda";
import { AgendaError, mapDb } from "./db-errors";
import { z } from "zod";

export type Ctx = RlsContext & { userId: string };

const DAY = 24 * 60 * 60 * 1000;
const individualKinds = ["EXPLORATORY", "PSYCHOTHERAPY", "PSYCHIATRY", "PSYCHIATRY_IJ", "MEV_INDIVIDUAL", "PSYCHOMETRY", "COUPLE_THERAPY"] as const;

async function patientNames(tx: Prisma.TransactionClient, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await tx.patient.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, fullNameEnc: true } });
  const c = fieldCipher();
  const out = new Map<string, string>();
  for (const r of rows) out.set(r.id, await c.decryptString(r.fullNameEnc, `patients.full_name_enc:${r.id}`));
  return out;
}

/* -------------------------------------------------------------------------- */
/* Disponibilidad del profesional                                              */
/* -------------------------------------------------------------------------- */

export async function myAvailability(ctx: Ctx, from: Date, to: Date) {
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    return tx.availabilityBlock.findMany({
      where: { practitionerId: me.id, endsAt: { gt: from }, startsAt: { lt: to } },
      orderBy: { startsAt: "asc" },
    });
  });
}

export async function addAvailability(ctx: Ctx, raw: unknown): Promise<string> {
  const input = AvailabilityInput.parse(raw);
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const me = await practitionerFor(tx, ctx.userId);
      if (input.serviceKinds.includes("PSYCHIATRY_IJ") && !me.acceptsMinors) throw new AgendaError("BOOK_PRACTITIONER_NO_MINORS");
      const id = randomUUID();
      await tx.availabilityBlock.create({
        data: {
          id, practitionerId: me.id, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt),
          modality: input.modality, serviceKinds: input.serviceKinds, isPublic: input.isPublic,
        },
      });
      await appendAudit(tx, { module: "CLINICAL", action: "AVAILABILITY_ADDED", entityType: "availability_block", entityId: id, metadata: { modality: input.modality, kinds: input.serviceKinds } });
      return id;
    }),
  );
}

/** Repite un bloque semanalmente (hasta 12 semanas). Los que chocan se informan, no detienen el resto. */
export async function addWeeklyAvailability(ctx: Ctx, raw: unknown, weeks: number) {
  const input = AvailabilityInput.parse(raw);
  const n = Math.min(Math.max(1, Math.floor(weeks)), 12);
  const created: string[] = [];
  const skipped: string[] = [];
  for (let w = 0; w < n; w++) {
    const s = new Date(Date.parse(input.startsAt) + w * 7 * DAY).toISOString();
    const e = new Date(Date.parse(input.endsAt) + w * 7 * DAY).toISOString();
    try {
      created.push(await addAvailability(ctx, { ...input, startsAt: s, endsAt: e }));
    } catch (err) {
      if (err instanceof AgendaError) skipped.push(s);
      else throw err;
    }
  }
  return { created: created.length, skipped };
}

export async function removeAvailability(ctx: Ctx, blockId: string): Promise<void> {
  await mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const me = await practitionerFor(tx, ctx.userId);
      const r = await tx.availabilityBlock.deleteMany({ where: { id: blockId, practitionerId: me.id } });
      if (r.count !== 1) throw new AgendaError("APPT_NOT_FOUND");
      await appendAudit(tx, { module: "CLINICAL", action: "AVAILABILITY_REMOVED", entityType: "availability_block", entityId: blockId });
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Agenda del profesional                                                      */
/* -------------------------------------------------------------------------- */

export interface AgendaItem {
  id: string;
  patientId: string;
  patientName: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  serviceKind: string;
  modality: string;
  sessionNumber: number;
  smaSessionId: string | null;
  noShowFrom: Date;
  hasSignedNote: boolean;
}

export async function practitionerAgenda(ctx: Ctx, from: Date, to: Date) {
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const [appts, smas] = await Promise.all([
      tx.appointment.findMany({
        where: { practitionerId: me.id, startsAt: { gte: from, lt: to }, smaSessionId: null },
        orderBy: { startsAt: "asc" },
        include: { notes: { where: { status: "SIGNED" }, select: { id: true }, take: 1 } },
      }),
      tx.smaSession.findMany({ where: { practitionerId: me.id, startsAt: { gte: from, lt: to } }, orderBy: { startsAt: "asc" } }),
    ]);
    const names = await patientNames(tx, appts.map((a) => a.patientId));
    const seats = await Promise.all(smas.map((s) => tx.$queryRaw<{ n: number }[]>`SELECT clinical_core.sma_seats_taken(${s.id}::uuid) AS n`));
    const items: AgendaItem[] = appts.map((a) => ({
      id: a.id, patientId: a.patientId, patientName: names.get(a.patientId) ?? "Paciente",
      startsAt: a.startsAt, endsAt: a.endsAt, status: a.status, serviceKind: a.serviceKind, modality: a.modality,
      sessionNumber: a.sessionNumber, smaSessionId: a.smaSessionId, noShowFrom: noShowAvailableAt(a.startsAt),
      hasSignedNote: a.notes.length > 0,
    }));
    return {
      practitionerId: me.id,
      items,
      sma: smas.map((s, i) => ({ id: s.id, startsAt: s.startsAt, durationMin: s.durationMin, topic: s.topic, closedAt: s.closedAt, seatsTaken: Number(seats[i]?.[0]?.n ?? 0), maxPatients: s.maxPatients })),
    };
  });
}

export async function startAppointment(ctx: Ctx, appointmentId: string): Promise<void> {
  await mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      await tx.$executeRaw`SELECT clinical_core.start_appointment(${appointmentId}::uuid, ${scheduling.startEarlyMinutes}::int)`;
      await appendAudit(tx, { module: "CLINICAL", action: "APPOINTMENT_STARTED", entityType: "appointment", entityId: appointmentId });
    }),
  );
}

/** Cierra la atención, consume el crédito, liquida al especialista y encola la boleta exenta. */
export async function completeAppointment(ctx: Ctx, appointmentId: string) {
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      await tx.$executeRaw`SELECT clinical_core.complete_appointment(${appointmentId}::uuid)`;
      const s = await settleAppointment(tx, appointmentId);
      await appendAudit(tx, { module: "CLINICAL", action: "APPOINTMENT_COMPLETED", entityType: "appointment", entityId: appointmentId, metadata: { settlementId: s.settlementId, boletaId: s.boletaId } });
      return s;
    }),
  );
}

/**
 * Botón de inasistencia: disponible tras 15 minutos de espera. La sesión se
 * descuenta del plan y el honorario se paga completo al especialista.
 */
export async function markNoShow(ctx: Ctx, appointmentId: string) {
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      await tx.$executeRaw`SELECT clinical_core.mark_no_show(${appointmentId}::uuid, ${scheduling.noShow.waitMinutesBeforeMarking}::int)`;
      const s = await settleAppointment(tx, appointmentId);
      await appendAudit(tx, { module: "CLINICAL", action: "APPOINTMENT_NO_SHOW", entityType: "appointment", entityId: appointmentId, metadata: { settlementId: s.settlementId } });
      return s;
    }),
  );
}

export const CancelInput = z.object({ reason: z.string().trim().min(3).max(300) });

/** Cancela una cita. Lo usan el profesional y el paciente; la base decide el resultado. */
export async function cancelAppointment(ctx: Ctx, appointmentId: string, raw: unknown): Promise<string> {
  const { reason } = CancelInput.parse(raw);
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string }[]>`
        SELECT clinical_core.cancel_appointment(${appointmentId}::uuid, ${reason}, ${scheduling.noShow.lateCancellationHours}::int) AS status`;
      const status = rows[0]!.status;
      // La cancelación tardía del paciente la liquida el proceso programado (el paciente no liquida).
      await appendAudit(tx, { module: "CLINICAL", action: `APPOINTMENT_${status}`, entityType: "appointment", entityId: appointmentId });
      return status;
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Lado del paciente                                                           */
/* -------------------------------------------------------------------------- */

export interface PlanCredits {
  planId: string;
  planCode: string;
  endsAt: Date | null;
  credits: { kind: ServiceKind; left: number }[];
}

export async function bookingOptions(ctx: Ctx, patientId: string) {
  return withRlsContext(ctx, async (tx) => {
    const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { birthDate: true } });
    if (!patient) throw new AgendaError("BOOK_PATIENT_INVALID");
    const plans = await tx.carePlan.findMany({ where: { patientId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });
    const withCredits: PlanCredits[] = [];
    for (const p of plans) {
      const kinds = Object.keys((p.sessionsTotal ?? {}) as Record<string, number>) as ServiceKind[];
      const credits: PlanCredits["credits"] = [];
      for (const k of kinds) {
        const r = await tx.$queryRaw<{ n: number }[]>`SELECT clinical_core.plan_credits_left(${p.id}::uuid, ${k}::clinical_core."ServiceKind") AS n`;
        credits.push({ kind: k, left: Number(r[0]?.n ?? 0) });
      }
      withCredits.push({ planId: p.id, planCode: p.planCode, endsAt: p.endsAt, credits });
    }
    const ring = await tx.ringFenceBooking.findMany({
      where: { patientId, cancelledAt: null, appointmentId: null },
      select: { id: true, month: true, partition: true },
      orderBy: { month: "asc" },
    });
    const directory = await practitionerDirectory(tx);
    const minor = (Date.now() - patient.birthDate.getTime()) / (365.25 * DAY) < 18;
    return {
      plans: withCredits,
      ringFence: ring.map((r) => ({ id: r.id, month: r.month.toISOString().slice(0, 7), partition: r.partition })),
      practitioners: directory.filter((d) => !minor || d.acceptsMinors),
      isMinor: minor,
    };
  });
}

export const SlotQuery = z.object({
  practitionerId: z.uuid(),
  kind: z.enum(individualKinds),
  from: z.iso.datetime({ offset: true }).optional(),
});

/** Horas libres de un profesional para un tipo de atención (próximos 30 días). */
export async function patientSlots(ctx: Ctx, patientId: string, raw: unknown, now = new Date()): Promise<Slot[]> {
  const q = SlotQuery.parse(raw);
  const from = q.from ? new Date(Math.max(Date.parse(q.from), now.getTime())) : now;
  const to = new Date(now.getTime() + scheduling.bookingHorizonDays * DAY);
  return withRlsContext(ctx, async (tx) => {
    const [blocks, busyRows, mine] = await Promise.all([
      tx.availabilityBlock.findMany({
        where: { practitionerId: q.practitionerId, endsAt: { gt: from }, startsAt: { lt: to }, modality: { not: "SMA_GROUP" } },
      }),
      tx.$queryRaw<{ starts_at: Date; ends_at: Date }[]>`
        SELECT starts_at, ends_at FROM clinical_core.practitioner_busy(${q.practitionerId}::uuid, ${from}::timestamptz, ${to}::timestamptz)`,
      tx.appointment.findMany({
        where: { patientId, status: { in: ["SCHEDULED", "CONFIRMED", "IN_PROGRESS"] }, startsAt: { lt: to }, endsAt: { gt: from } },
        select: { startsAt: true, endsAt: true },
      }),
    ]);
    const busy: Busy[] = [...busyRows.map((b) => ({ startsAt: b.starts_at, endsAt: b.ends_at })), ...mine];
    return availableSlots(
      blocks.map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt, modality: b.modality as Modality, serviceKinds: b.serviceKinds })),
      busy,
      q.kind,
      now,
    ).filter((s) => s.startsAt >= from);
  });
}

export const BookInput = z.object({
  planId: z.uuid(),
  practitionerId: z.uuid(),
  kind: z.enum(individualKinds),
  modality: z.enum(["ONLINE", "FLEX_BOX_SANTIAGO", "ON_SITE"]),
  startsAt: z.iso.datetime({ offset: true }),
  ringBookingId: z.uuid().optional(),
});

/** Reserva. La sirve el paciente (o su representante) y también la administración. */
export async function bookAppointment(ctx: Ctx, patientId: string, raw: unknown) {
  const input = BookInput.parse(raw);
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(startsAt.getTime() + sessionMinutes(input.kind) * 60_000);
  if (startsAt.getTime() < Date.now() + scheduling.minLeadHours * 3_600_000 && ctx.role === "PATIENT") {
    throw new AgendaError("BOOK_TIME_INVALID", `Reserva con al menos ${scheduling.minLeadHours} horas de anticipación.`);
  }
  const id = randomUUID();
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ n: number }[]>`
        SELECT clinical_core.book_appointment(
          ${id}::uuid, ${patientId}::uuid, ${input.practitionerId}::uuid, ${input.planId}::uuid,
          ${input.kind}::clinical_core."ServiceKind", ${input.modality}::clinical_core."Modality",
          ${startsAt}::timestamptz, ${endsAt}::timestamptz, ${input.ringBookingId ?? null}::uuid) AS n`;
      await appendAudit(tx, { module: "CLINICAL", action: "APPOINTMENT_BOOKED", entityType: "appointment", entityId: id, metadata: { kind: input.kind, modality: input.modality } });
      return { id, sessionNumber: Number(rows[0]?.n ?? 0), startsAt, endsAt };
    }),
  );
}

export interface PatientAppointment {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  serviceKind: string;
  modality: string;
  sessionNumber: number;
  practitionerName: string;
  practitionerRnpi: string | null;
  smaSessionId: string | null;
  cancelOutcome: "CANCELLED_BY_PATIENT" | "CANCELLED_LATE" | null;
  canJoin: boolean;
}

export async function patientAppointments(ctx: Ctx, patientId: string, now = new Date()): Promise<PatientAppointment[]> {
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.appointment.findMany({
      where: { patientId, startsAt: { gte: new Date(now.getTime() - 60 * DAY) } },
      orderBy: { startsAt: "asc" },
      take: 100,
    });
    const dir = new Map((await practitionerDirectory(tx, [...new Set(rows.map((r) => r.practitionerId))])).map((d) => [d.id, d]));
    return rows.map((a) => {
      const open = a.status === "SCHEDULED" || a.status === "CONFIRMED";
      return {
        id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, status: a.status, serviceKind: a.serviceKind, modality: a.modality,
        sessionNumber: a.sessionNumber, practitionerName: dir.get(a.practitionerId)?.displayName ?? "Profesional",
        practitionerRnpi: dir.get(a.practitionerId)?.rnpi ?? null, smaSessionId: a.smaSessionId,
        cancelOutcome: open && a.startsAt > now ? patientCancelOutcome(a.startsAt, now) : null,
        canJoin: (a.modality === "ONLINE" || a.modality === "SMA_GROUP") && ["SCHEDULED", "CONFIRMED", "IN_PROGRESS"].includes(a.status)
          && joinWindow(a.startsAt, a.endsAt, now) === "OPEN",
      };
    });
  });
}

export const joinConfig = telemedicine;
