/**
 * Consulta Médica Grupal (SMA) de Medicina del Estilo de Vida: 60 minutos,
 * 6 a 8 pacientes adultos, turno individual de 4 minutos, chat privado 1:1,
 * cierre con una evolución individual por asistente y emisión masiva de
 * boletas exentas individuales.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withRlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import { groupMedicalVisitSMA } from "@/config/koinonos.config";
import { appendAudit } from "@/modules/audit/application/append";
import { practitionerFor } from "@/modules/clinical/application/chart-service";
import { practitionerDirectory } from "@/modules/clinical/application/directory";
import { diagnosisAad } from "@/modules/clinical/domain/diagnoses";
import { ageYears } from "@/modules/patient-portal/application/consent-service";
import { settleAppointment, type SettlementResult } from "@/modules/retention/application/settlement";
import { smaViability, SmaCreateInput, turnRemainingSeconds } from "../domain/agenda";
import { AgendaError, mapDb } from "./db-errors";
import type { Ctx } from "./agenda-service";

export async function createSma(ctx: Ctx, raw: unknown): Promise<string> {
  const input = SmaCreateInput.parse(raw);
  const startsAt = new Date(input.startsAt);
  if (startsAt.getTime() <= Date.now()) throw new AgendaError("BOOK_TIME_INVALID");
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const me = await practitionerFor(tx, ctx.userId);
      const id = randomUUID();
      await tx.smaSession.create({
        data: {
          id, practitionerId: me.id, startsAt, topic: input.topic,
          durationMin: groupMedicalVisitSMA.durationMinutes, minPatients: groupMedicalVisitSMA.minPatients, maxPatients: groupMedicalVisitSMA.maxPatients,
        },
      });
      await appendAudit(tx, { module: "CLINICAL", action: "SMA_CREATED", entityType: "sma_session", entityId: id });
      return id;
    }),
  );
}

/** SMA abiertas para inscribirse (sin revelar quiénes participan). */
export async function openSmaSessions(ctx: Ctx, now = new Date()) {
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.smaSession.findMany({ where: { closedAt: null, startsAt: { gt: now } }, orderBy: { startsAt: "asc" }, take: 50 });
    const dir = new Map((await practitionerDirectory(tx, [...new Set(rows.map((r) => r.practitionerId))])).map((d) => [d.id, d]));
    const out = [];
    for (const s of rows) {
      const n = Number((await tx.$queryRaw<{ n: number }[]>`SELECT clinical_core.sma_seats_taken(${s.id}::uuid) AS n`)[0]?.n ?? 0);
      out.push({
        id: s.id, startsAt: s.startsAt, durationMin: s.durationMin, topic: s.topic,
        seatsTaken: n, seatsLeft: Math.max(0, s.maxPatients - n), viability: smaViability(n),
        practitionerName: dir.get(s.practitionerId)?.displayName ?? "Médico MEV", practitionerRnpi: dir.get(s.practitionerId)?.rnpi ?? null,
      });
    }
    return out;
  });
}

export const EnrollInput = z.object({ planId: z.uuid() });

export async function enrollSma(ctx: Ctx, patientId: string, smaId: string, raw: unknown) {
  const { planId } = EnrollInput.parse(raw);
  const appointmentId = randomUUID();
  return mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const r = await tx.$queryRaw<{ n: number }[]>`
        SELECT clinical_core.sma_enroll(${smaId}::uuid, ${patientId}::uuid, ${planId}::uuid, ${appointmentId}::uuid) AS n`;
      await appendAudit(tx, { module: "CLINICAL", action: "SMA_ENROLLED", entityType: "sma_session", entityId: smaId, metadata: { appointmentId } });
      return { appointmentId, sessionNumber: Number(r[0]?.n ?? 0) };
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Sala del médico                                                             */
/* -------------------------------------------------------------------------- */

export interface SmaPanelPatient {
  patientId: string;
  appointmentId: string | null;
  name: string;
  age: number;
  attended: boolean | null;
  turnStartedAt: Date | null;
  turnEndedAt: Date | null;
  turnRemainingSeconds: number | null;
  noteStatus: "NONE" | "DRAFT" | "SIGNED";
  noteId: string | null;
  diagnoses: { code: string; label: string }[];
  openAlerts: number;
  lastHabits: { date: string; sleepHours: number | null; movementMinutes: number | null; vegetableServings: number | null } | null;
  lastPhq9: number | null;
}

export async function smaRoom(ctx: Ctx, smaId: string, now = new Date()) {
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const s = await tx.smaSession.findUnique({ where: { id: smaId }, include: { participants: true } });
    if (!s || s.practitionerId !== me.id) throw new AgendaError("SMA_FORBIDDEN");
    const ids = s.participants.map((p) => p.patientId);
    const appointmentIds = s.participants.map((p) => p.appointmentId).filter((x): x is string => !!x);
    const [patients, notes, diagnoses, alerts, habits, phq9] = await Promise.all([
      tx.patient.findMany({ where: { id: { in: ids } }, select: { id: true, fullNameEnc: true, birthDate: true } }),
      tx.clinicalNote.findMany({ where: { appointmentId: { in: appointmentIds }, authorId: me.id }, select: { id: true, appointmentId: true, status: true } }),
      tx.diagnosis.findMany({ where: { patientId: { in: ids }, resolvedAt: null }, select: { patientId: true, code: true, labelEnc: true } }),
      tx.earlyWarningAlert.groupBy({ by: ["patientId"], where: { patientId: { in: ids }, status: { not: "RESOLVED" } }, _count: { _all: true } }),
      tx.habitLog.findMany({ where: { patientId: { in: ids } }, orderBy: { logDate: "desc" }, distinct: ["patientId"] }),
      tx.romAssessment.findMany({ where: { patientId: { in: ids }, instrument: "PHQ9", status: "COMPLETED" }, orderBy: { completedAt: "desc" }, distinct: ["patientId"], select: { patientId: true, totalScore: true } }),
    ]);
    await appendAudit(tx, { module: "CLINICAL", action: "SMA_PANEL_VIEWED", entityType: "sma_session", entityId: smaId, metadata: { participants: ids.length } });

    const c = fieldCipher();
    const byId = new Map(patients.map((p) => [p.id, p]));
    const list: SmaPanelPatient[] = [];
    for (const part of s.participants) {
      const p = byId.get(part.patientId);
      const note = notes.find((n) => n.appointmentId === part.appointmentId);
      const h = habits.find((x) => x.patientId === part.patientId);
      list.push({
        patientId: part.patientId,
        appointmentId: part.appointmentId,
        name: p ? await c.decryptString(p.fullNameEnc, `patients.full_name_enc:${p.id}`) : "Paciente",
        age: p ? ageYears(p.birthDate) : 0,
        attended: part.attended,
        turnStartedAt: part.turnStartedAt,
        turnEndedAt: part.turnEndedAt,
        turnRemainingSeconds: turnRemainingSeconds(part, now),
        noteStatus: note ? (note.status as "DRAFT" | "SIGNED") : "NONE",
        noteId: note?.id ?? null,
        diagnoses: await Promise.all(
          diagnoses.filter((d) => d.patientId === part.patientId).map(async (d) => ({ code: d.code, label: await c.decryptString(d.labelEnc, diagnosisAad(d.patientId)) })),
        ),
        openAlerts: alerts.find((a) => a.patientId === part.patientId)?._count._all ?? 0,
        lastHabits: h ? {
          date: h.logDate.toISOString().slice(0, 10), sleepHours: h.sleepHours === null ? null : Number(h.sleepHours),
          movementMinutes: h.movementMinutes, vegetableServings: h.vegetableServings,
        } : null,
        lastPhq9: phq9.find((x) => x.patientId === part.patientId)?.totalScore ?? null,
      });
    }
    list.sort((a, b) => a.name.localeCompare(b.name, "es"));
    return {
      id: s.id, startsAt: s.startsAt, durationMin: s.durationMin, topic: s.topic, closedAt: s.closedAt,
      minPatients: s.minPatients, maxPatients: s.maxPatients, minutesPerPatient: groupMedicalVisitSMA.minutesPerPatient,
      viability: smaViability(list.length), participants: list,
      practitioner: { id: me.id, rnpi: me.rnpiVerifiedAt ? me.rnpiNumber : null },
    };
  });
}

export const TurnInput = z.object({ patientId: z.uuid(), action: z.enum(["START", "END", "PRESENT", "ABSENT"]) });

export async function smaTurn(ctx: Ctx, smaId: string, raw: unknown): Promise<void> {
  const t = TurnInput.parse(raw);
  await mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      await tx.$executeRaw`SELECT clinical_core.sma_turn(${smaId}::uuid, ${t.patientId}::uuid, ${t.action})`;
      await appendAudit(tx, { module: "CLINICAL", action: `SMA_TURN_${t.action}`, entityType: "sma_session", entityId: smaId });
    }),
  );
}

/**
 * Cierre: asistentes → realizadas, ausentes → inasistencia. Liquida cada cita
 * y encola en lote las boletas exentas individuales de los asistentes.
 */
export async function closeSma(ctx: Ctx, smaId: string): Promise<{ completed: number; noShows: number; boletas: number; results: SettlementResult[] }> {
  return mapDb(() =>
    withRlsContext(
      ctx,
      async (tx) => {
        await tx.$queryRaw`SELECT * FROM clinical_core.sma_close(${smaId}::uuid)`;
        const appts = await tx.appointment.findMany({
          where: { smaSessionId: smaId, status: { in: ["COMPLETED", "NO_SHOW"] } },
          select: { id: true, status: true },
        });
        const results: SettlementResult[] = [];
        for (const a of appts) results.push(await settleAppointment(tx, a.id));
        const completed = appts.filter((a) => a.status === "COMPLETED").length;
        const boletas = results.filter((r) => r.boletaId).length;
        await appendAudit(tx, {
          module: "CLINICAL", action: "SMA_CLOSED", entityType: "sma_session", entityId: smaId,
          metadata: { completed, noShows: appts.length - completed, boletas },
        });
        return { completed, noShows: appts.length - completed, boletas, results };
      },
      { timeoutMs: 30_000 },
    ),
  );
}
