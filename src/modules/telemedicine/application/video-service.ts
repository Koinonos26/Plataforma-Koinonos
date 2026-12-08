/**
 * Ingreso a la sala de videoconsulta (individual o SMA).
 *
 * Verifica, con el contexto RLS de quien entra: que la cita sea suya (paciente,
 * representante o profesional), modalidad en línea, estado abierto, ventana
 * horaria y consentimiento firmado. Entrega:
 *  - token del SFU con permisos mínimos (sin grabación);
 *  - llave E2EE de la sala, derivada con HMAC y nunca almacenada;
 *  - metadatos visibles: RNPI y profesión del profesional (Norma Técnica 237).
 * Al entrar el profesional, la cita pasa a "en curso".
 */
import { withRlsContext } from "@/lib/db/rls";
import { fieldCipher, lookupHash } from "@/lib/security/crypto";
import type { Prisma } from "@/generated/prisma/client";
import { telemedicine } from "@/config/koinonos.config";
import { appendAudit } from "@/modules/audit/application/append";
import { practitionerDirectory } from "@/modules/clinical/application/directory";
import { AgendaError, mapDb } from "@/modules/scheduling/application/db-errors";
import type { Ctx } from "@/modules/scheduling/application/agenda-service";
import { joinWindow, TelemetryInput } from "../domain/quality";
import type { JoinCredentials } from "../domain/provider";
import { videoProvider } from "../infrastructure/livekit";

export interface RoomTicket {
  credentials: JoinCredentials;
  e2eeKey: string;
  room: string;
  role: "PRACTITIONER" | "PATIENT";
  appointmentId: string | null;
  smaSessionId: string | null;
  startsAt: Date;
  endsAt: Date;
  practitioner: { name: string; profession: string; rnpi: string | null };
  recording: false;
  telemetryEverySeconds: number;
}

/** Llave de cifrado de extremo a extremo de la sala (no se guarda: se deriva). */
export function roomE2eeKey(room: string): string {
  return Buffer.from(lookupHash(room, "video:e2ee"), "hex").toString("base64");
}

function identityFor(userId: string, room: string): string {
  return `u-${lookupHash(`${userId}:${room}`, "video:identity").slice(0, 20)}`;
}

async function firstName(tx: Prisma.TransactionClient, patientId: string): Promise<string> {
  const p = await tx.patient.findUnique({ where: { id: patientId }, select: { fullNameEnc: true } });
  if (!p) return "Paciente";
  const full = await fieldCipher().decryptString(p.fullNameEnc, `patients.full_name_enc:${patientId}`);
  return full.trim().split(/\s+/)[0] ?? "Paciente";
}

async function hasConsent(tx: Prisma.TransactionClient, patientId: string): Promise<boolean> {
  const r = await tx.$queryRaw<{ ok: boolean }[]>`SELECT clinical_core.has_valid_consent(${patientId}::uuid) AS ok`;
  return !!r[0]?.ok;
}

async function myPractitionerId(tx: Prisma.TransactionClient): Promise<string | null> {
  const r = await tx.$queryRaw<{ id: string | null }[]>`SELECT clinical_core.ctx_practitioner_id() AS id`;
  return r[0]?.id ?? null;
}

const OPEN = ["SCHEDULED", "CONFIRMED", "IN_PROGRESS"];

export async function joinAppointment(ctx: Ctx, appointmentId: string, ipHash?: string | null, now = new Date()): Promise<RoomTicket> {
  const ticket = await mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const a = await tx.appointment.findUnique({ where: { id: appointmentId } });
      if (!a || !a.videoRoomId) throw new AgendaError("APPT_NOT_FOUND");
      if (a.modality !== "ONLINE") throw new AgendaError("VIDEO_NOT_ONLINE", "Esta atención no es en línea.");
      if (!OPEN.includes(a.status)) throw new AgendaError("APPT_NOT_OPEN");
      const w = joinWindow(a.startsAt, a.endsAt, now);
      if (w === "TOO_EARLY") throw new AgendaError("VIDEO_TOO_EARLY", `La sala abre ${telemedicine.joinOpensMinutesBefore} minutos antes de la hora.`);
      if (w === "CLOSED") throw new AgendaError("VIDEO_CLOSED", "La sala de esta atención ya cerró.");
      if (!(await hasConsent(tx, a.patientId))) throw new AgendaError("CONSENT_REQUIRED");

      const mine = await myPractitionerId(tx);
      const role: RoomTicket["role"] = mine === a.practitionerId ? "PRACTITIONER" : "PATIENT";
      // Otro miembro del equipo de cuidado puede ver la cita, pero no entra a la sala.
      if (role === "PATIENT" && ctx.role !== "PATIENT" && ctx.role !== "GUARDIAN") throw new AgendaError("APPT_NOT_FOUND");
      if (role === "PRACTITIONER" && a.status !== "IN_PROGRESS") {
        await tx.$executeRaw`SELECT clinical_core.start_appointment(${a.id}::uuid, ${telemedicine.joinOpensMinutesBefore}::int)`;
      }
      const [pr] = await practitionerDirectory(tx, [a.practitionerId]);
      const displayName = role === "PRACTITIONER" ? (pr?.displayName ?? "Profesional") : await firstName(tx, a.patientId);
      await appendAudit(tx, { module: "CLINICAL", action: "VIDEO_JOINED", entityType: "appointment", entityId: a.id, ipHash, metadata: { role } });
      return { a, role, pr, displayName };
    }),
  );
  const { a, role, pr, displayName } = ticket;
  const ttl = Math.max(60, Math.min(telemedicine.tokenTtlMinutes * 60, Math.ceil((a.endsAt.getTime() - now.getTime()) / 1000) + telemedicine.joinClosesMinutesAfter * 60));
  const credentials = await videoProvider().issueJoin({
    room: a.videoRoomId!,
    identity: identityFor(ctx.userId, a.videoRoomId!),
    displayName,
    canPublish: true,
    ttlSeconds: ttl,
    metadata: role === "PRACTITIONER"
      ? { role, profession: pr?.profession ?? "", rnpi: pr?.rnpi ?? "" }
      : { role },
  });
  return {
    credentials, e2eeKey: roomE2eeKey(a.videoRoomId!), room: a.videoRoomId!, role,
    appointmentId: a.id, smaSessionId: null, startsAt: a.startsAt, endsAt: a.endsAt,
    practitioner: { name: pr?.displayName ?? "Profesional", profession: pr?.profession ?? "", rnpi: pr?.rnpi ?? null },
    recording: false, telemetryEverySeconds: telemedicine.audioFallback.sampleEverySeconds,
  };
}

/** Sala grupal SMA: el médico de la sesión o un paciente inscrito. */
export async function joinSma(ctx: Ctx, smaId: string, ipHash?: string | null, now = new Date()): Promise<RoomTicket> {
  const data = await mapDb(() =>
    withRlsContext(ctx, async (tx) => {
      const s = await tx.smaSession.findUnique({ where: { id: smaId } });
      if (!s || s.closedAt) throw new AgendaError("SMA_CLOSED");
      const endsAt = new Date(s.startsAt.getTime() + s.durationMin * 60_000);
      const w = joinWindow(s.startsAt, endsAt, now);
      if (w === "TOO_EARLY") throw new AgendaError("VIDEO_TOO_EARLY", `La sala abre ${telemedicine.joinOpensMinutesBefore} minutos antes de la hora.`);
      if (w === "CLOSED") throw new AgendaError("VIDEO_CLOSED", "La sesión grupal ya terminó.");
      const mine = await myPractitionerId(tx);
      let role: RoomTicket["role"];
      let appointmentId: string | null = null;
      let displayName: string;
      const [pr] = await practitionerDirectory(tx, [s.practitionerId]);
      if (mine === s.practitionerId) {
        role = "PRACTITIONER";
        displayName = pr?.displayName ?? "Médico MEV";
      } else {
        if (ctx.role !== "PATIENT" && ctx.role !== "GUARDIAN") throw new AgendaError("SMA_FORBIDDEN");
        // RLS: solo aparece la cita del propio paciente (o de su representado).
        const a = await tx.appointment.findFirst({ where: { smaSessionId: smaId, status: { in: OPEN as never } } });
        if (!a) throw new AgendaError("SMA_FORBIDDEN");
        if (!(await hasConsent(tx, a.patientId))) throw new AgendaError("CONSENT_REQUIRED");
        role = "PATIENT";
        appointmentId = a.id;
        displayName = await firstName(tx, a.patientId);
      }
      await appendAudit(tx, { module: "CLINICAL", action: "VIDEO_JOINED", entityType: "sma_session", entityId: smaId, ipHash, metadata: { role } });
      return { s, endsAt, role, appointmentId, displayName, pr };
    }),
  );
  const room = `sma-${smaId.replace(/-/g, "")}`;
  const credentials = await videoProvider().issueJoin({
    room,
    identity: identityFor(ctx.userId, room),
    displayName: data.displayName,
    canPublish: true,
    ttlSeconds: telemedicine.tokenTtlMinutes * 60,
    metadata: data.role === "PRACTITIONER"
      ? { role: data.role, profession: data.pr?.profession ?? "", rnpi: data.pr?.rnpi ?? "" }
      : { role: data.role, appointmentId: data.appointmentId ?? "" },
  });
  return {
    credentials, e2eeKey: roomE2eeKey(room), room, role: data.role, appointmentId: data.appointmentId, smaSessionId: smaId,
    startsAt: data.s.startsAt, endsAt: data.endsAt,
    practitioner: { name: data.pr?.displayName ?? "Médico MEV", profession: data.pr?.profession ?? "", rnpi: data.pr?.rnpi ?? null },
    recording: false, telemetryEverySeconds: telemedicine.audioFallback.sampleEverySeconds,
  };
}

/** Telemetría de calidad (sin audio ni video): bitrate, pérdida, latencia, modo solo audio. */
export async function recordTelemetry(ctx: Ctx, appointmentId: string, raw: unknown): Promise<void> {
  const t = TelemetryInput.parse(raw);
  await withRlsContext(ctx, async (tx) => {
    const a = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { practitionerId: true } });
    if (!a) throw new AgendaError("APPT_NOT_FOUND");
    const mine = await myPractitionerId(tx);
    await tx.callQualityTelemetry.create({
      data: {
        appointmentId,
        bitrateKbps: t.bitrateKbps ?? null,
        packetLossPct: t.packetLossPct ?? null,
        rttMs: t.rttMs ?? null,
        audioOnly: t.audioOnly,
        preflightOk: t.preflightOk ?? null,
        participant: mine === a.practitionerId ? "PRACTITIONER" : "PATIENT",
      },
    });
  });
}
