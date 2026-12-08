/**
 * Procesos programados (contexto SYSTEM, conexión koinonos_jobs).
 *
 * Avisos al paciente (reglas 5 y 6 aprobadas). Cada proceso "reclama" el
 * evento en notification_log (o rom_assessments) y lo deja en la bandeja
 * clinical_core.notification_outbox, un registro por destinatario (paciente o
 * cada representante legal) con idempotency_key = sha256(ref_id:trigger). El
 * aviso in-app se crea en el mismo momento. El despachador (`outbox`) envía:
 *  - WhatsApp primero si la plantilla es UTILITY (o la cuenta es de alto riesgo
 *    cuando la plantilla fue reclasificada a MARKETING); correo si no.
 *  - Máximo 2 reintentos (+5 y +15 min), solo 5xx o timeout sin wamid.
 *  - Con wamid o error permanente: respaldo por correo e incidencia.
 *
 * Otros procesos: liquidación de cancelaciones tardías, liberación de
 * liquidaciones retenidas (HELD) cuando la cuota se recupera y aviso del día 25
 * de recetas retenidas y cheque.
 */
import type { Prisma } from "@/generated/prisma/client";
import { withSystemContext } from "@/lib/db/jobs";
import { clinicalRecord, patientRetention } from "@/config/koinonos.config";
import {
  defaultEmail, defaultWhatsApp, formatChileDate, formatChileDateTime, formatChileTime,
  type EmailSender, type TriggerType, type WhatsAppSender, type WhatsAppTemplate,
} from "@/lib/notify/messenger";
import { decideAfterWhatsApp, idempotencyKey, isHighRisk, noticeContent, primaryChannel, type IncidentKind, type NoticeContent, type NoticeData } from "../domain/outbox";
import { settleAppointment } from "./settlement";

export const romSchedule = {
  hoursBefore: 24,
  sessions: [1, 5, 9],
  instruments: ["PHQ9", "GAD7", "BAT12"],
} as const;

export interface JobResult {
  job: string;
  claimed: number;
  /** Registros dejados en la bandeja (o enviados/liquidados, según el proceso). */
  sent: number;
  failed: number;
  noContact: number;
}

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const firstName = (displayName: string | null) => (displayName ?? "").trim().split(/\s+/)[0] || "Hola";

interface Contact {
  user_id: string;
  phone_e164: string | null;
  email: string | null;
  display_name: string | null;
}

async function contactsOf(tx: Prisma.TransactionClient, patientId: string): Promise<Contact[]> {
  return tx.$queryRaw<Contact[]>`SELECT user_id, phone_e164, email, display_name FROM clinical_core.patient_contacts(${patientId}::uuid)`;
}

async function logIncident(tx: Prisma.TransactionClient, kind: IncidentKind, refId: string | null, detail: string) {
  await tx.$executeRaw`INSERT INTO platform.ops_incidents (kind, ref_id, detail) VALUES (${kind}, ${refId}::uuid, ${detail.slice(0, 300)})`;
}

/**
 * Deja un aviso en la bandeja para cada destinatario y crea el aviso in-app.
 * Idempotente: si la clave ya existe para un destinatario, no se duplica.
 */
async function enqueue(
  tx: Prisma.TransactionClient,
  input: { refId: string; trigger: TriggerType; patientId: string; build: (firstName: string) => NoticeData; highRisk?: boolean },
  r: JobResult,
): Promise<void> {
  const contacts = await contactsOf(tx, input.patientId);
  if (!contacts.length) {
    r.noContact += 1;
    await logIncident(tx, "NO_CONTACT", input.patientId, `Sin destinatario activo para ${input.trigger}`);
    return;
  }
  const key = idempotencyKey(input.refId, input.trigger);
  const channel = primaryChannel(input.trigger, { highRisk: input.highRisk });
  let inserted = 0;
  let inApp: NoticeContent["inApp"] | null = null;
  for (const c of contacts) {
    const content = noticeContent(input.build(firstName(c.display_name)), appUrl());
    inApp ??= content.inApp;
    const params = JSON.stringify({ whatsapp: content.whatsapp, email: content.email });
    inserted += await tx.$executeRaw`
      INSERT INTO clinical_core.notification_outbox (idempotency_key, ref_id, trigger_type, patient_id, recipient_user_id, primary_channel, params)
      VALUES (${key}, ${input.refId}::uuid, ${input.trigger}, ${input.patientId}::uuid, ${c.user_id}::uuid, ${channel}, ${params}::jsonb)
      ON CONFLICT (idempotency_key, recipient_user_id) DO NOTHING`;
  }
  if (inserted > 0 && inApp) {
    await tx.$executeRaw`
      INSERT INTO clinical_core.patient_notifications (patient_id, kind, title, body, link)
      VALUES (${input.patientId}::uuid, ${input.trigger}, ${inApp.title}, ${inApp.body}, ${inApp.link})`;
  }
  r.sent += inserted;
}

/* -------------------------------------------------------------------------- */
/* Productores de avisos                                                      */
/* -------------------------------------------------------------------------- */

export async function runAppointmentReminders(): Promise<JobResult[]> {
  const out: JobResult[] = [];
  for (const hours of patientRetention.reminderHoursBefore) {
    const kind = hours >= 24 ? "REMIND_48H" : "REMIND_2H";
    const trigger: WhatsAppTemplate = hours >= 24 ? "recordatorio_48h" : "recordatorio_2h";
    // Ventana: entre (h − 1) y h horas antes, para que una ejecución cada 15 min no deje huecos.
    const r: JobResult = { job: kind, claimed: 0, sent: 0, failed: 0, noContact: 0 };
    await withSystemContext(async (tx) => {
      const due = await tx.$queryRaw<{ appointment_id: string; patient_id: string; starts_at: Date; modality: string }[]>`
        SELECT appointment_id, patient_id, starts_at, modality::text AS modality
          FROM clinical_core.claim_appointment_reminders(${kind}, make_interval(hours => ${hours - 1}::int), make_interval(hours => ${hours}::int))`;
      r.claimed = due.length;
      for (const d of due) {
        await enqueue(tx, {
          refId: d.appointment_id, trigger, patientId: d.patient_id,
          build: (name) =>
            trigger === "recordatorio_48h"
              ? { trigger, firstName: name, when: formatChileDateTime(d.starts_at), link: "/portal/agenda" }
              : { trigger, firstName: name, time: formatChileTime(d.starts_at), link: "/portal/agenda" },
        }, r);
      }
    });
    out.push(r);
  }
  return out;
}

export async function runRomDispatch(): Promise<JobResult> {
  const r: JobResult = { job: "ROM_DISPATCH", claimed: 0, sent: 0, failed: 0, noContact: 0 };
  await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ assessment_id: string; patient_id: string; appointment_id: string }[]>`
      SELECT assessment_id, patient_id, appointment_id
        FROM clinical_core.rom_dispatch_due(${romSchedule.hoursBefore}::int, ${[...romSchedule.sessions]}::int[], ${[...romSchedule.instruments]}::text[])`;
    r.claimed = rows.length;
    // Un aviso por cita, aunque tenga varios cuestionarios.
    const byAppointment = new Map(rows.map((x) => [x.appointment_id, x.patient_id]));
    for (const [appointmentId, patientId] of byAppointment) {
      await enqueue(tx, {
        refId: appointmentId, trigger: "alerta_rom_24h", patientId,
        build: (name) => ({ trigger: "alerta_rom_24h", firstName: name, link: "/portal" }),
      }, r);
    }
  });
  return r;
}

/**
 * Inactividad de 12 días: solo habla de créditos ya pagados y su vencimiento.
 * Sin créditos disponibles no se envía nada.
 */
export async function runInactivityAlerts(now = new Date()): Promise<JobResult> {
  const r: JobResult = { job: "INACTIVITY_12D", claimed: 0, sent: 0, failed: 0, noContact: 0 };
  await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ patient_id: string; care_plan_id: string }[]>`
      SELECT * FROM clinical_core.claim_inactive_patients(${patientRetention.inactivityAlertDays}::int)`;
    r.claimed = rows.length;
    for (const row of rows) {
      const snap = (await tx.$queryRaw<{ credits_left: number; ends_at: Date | null; days_inactive: number }[]>`
        SELECT * FROM clinical_core.plan_risk_snapshot(${row.care_plan_id}::uuid)`)[0];
      if (!snap || snap.credits_left <= 0 || !snap.ends_at) continue;
      const expiresOn = formatChileDate(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(snap.ends_at));
      await enqueue(tx, {
        refId: row.care_plan_id, trigger: "inactividad_12d", patientId: row.patient_id,
        highRisk: isHighRisk({ creditsLeft: snap.credits_left, endsAt: snap.ends_at, daysInactive: snap.days_inactive }, now),
        build: (name) => ({ trigger: "inactividad_12d", firstName: name, creditsLeft: snap.credits_left, expiresOn, link: "/portal/agenda" }),
      }, r);
    }
  });
  return r;
}

/** Aviso del día 25 de recetas retenidas y cheque (correo + in-app). */
export async function runPrescriptionExpiryAlerts(): Promise<JobResult> {
  const r: JobResult = { job: "RX_EXPIRY_25D", claimed: 0, sent: 0, failed: 0, noContact: 0 };
  await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ prescription_id: string; patient_id: string; valid_until: Date }[]>`
      SELECT * FROM clinical_core.claim_rx_expiry_alerts(${clinicalRecord.prescriptionValidity.expiryAlertDay}::int)`;
    r.claimed = rows.length;
    for (const row of rows) {
      const expiresOn = formatChileDate(row.valid_until.toISOString().slice(0, 10));
      await enqueue(tx, {
        refId: row.prescription_id, trigger: "receta_vence_25d", patientId: row.patient_id,
        build: (name) => ({ trigger: "receta_vence_25d", firstName: name, expiresOn, link: "/portal/agenda" }),
      }, r);
    }
  });
  return r;
}

/* -------------------------------------------------------------------------- */
/* Despachador de la bandeja                                                  */
/* -------------------------------------------------------------------------- */

interface OutboxRow {
  id: string;
  ref_id: string;
  trigger_type: TriggerType;
  patient_id: string;
  recipient_user_id: string;
  primary_channel: "WHATSAPP" | "EMAIL";
  params: { whatsapp: string[]; email: { subject: string; text: string } };
  attempts: number;
}

/** Tiempo que un registro queda reservado mientras se envía (evita dobles envíos entre ejecuciones). */
const LEASE_MINUTES = 2;

async function sendEmailFallback(
  email: EmailSender, row: OutboxRow, contact: Contact | undefined,
): Promise<{ ok: true } | { ok: false; incident: IncidentKind; error: string }> {
  if (!contact?.email) return { ok: false, incident: "NO_CONTACT", error: "Sin correo registrado" };
  try {
    await email.send({ to: contact.email, subject: row.params.email.subject, text: row.params.email.text });
    return { ok: true };
  } catch (e) {
    return { ok: false, incident: "EMAIL_FAILED", error: e instanceof Error ? e.message.slice(0, 200) : "SMTP" };
  }
}

export async function runOutboxDispatch(
  senders: { whatsapp?: WhatsAppSender; email?: EmailSender } = {},
  now = new Date(),
): Promise<JobResult> {
  const wa = senders.whatsapp ?? defaultWhatsApp();
  const email = senders.email ?? defaultEmail();
  const r: JobResult = { job: "OUTBOX", claimed: 0, sent: 0, failed: 0, noContact: 0 };

  const batch = await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      UPDATE clinical_core.notification_outbox o
         SET next_attempt_at = ${now}::timestamptz + make_interval(mins => ${LEASE_MINUTES}::int), updated_at = now()
       WHERE o.id IN (
         SELECT id FROM clinical_core.notification_outbox
          WHERE status IN ('PENDING','RETRY') AND next_attempt_at <= ${now}::timestamptz
          ORDER BY next_attempt_at LIMIT 100 FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.ref_id, o.trigger_type, o.patient_id, o.recipient_user_id, o.primary_channel, o.params, o.attempts`;
    const contacts = new Map<string, Contact>();
    for (const pid of new Set(rows.map((x) => x.patient_id))) {
      for (const c of await contactsOf(tx, pid)) contacts.set(`${pid}:${c.user_id}`, c);
    }
    return { rows, contacts };
  });
  r.claimed = batch.rows.length;

  for (const row of batch.rows) {
    const contact = batch.contacts.get(`${row.patient_id}:${row.recipient_user_id}`);
    let fallback: { attempts: number; wamid: string | null; error: string | null; incident: IncidentKind | null } | null = null;

    if (row.primary_channel === "WHATSAPP" && contact?.phone_e164 && row.params.whatsapp.length) {
      const res = await wa.send(contact.phone_e164, row.trigger_type as WhatsAppTemplate, row.params.whatsapp);
      const d = decideAfterWhatsApp(row.attempts, res, now);
      if (d.action === "SENT") {
        await withSystemContext((tx) => tx.$executeRaw`
          UPDATE clinical_core.notification_outbox SET status = 'SENT', attempts = attempts + 1, wamid = ${d.wamid}, last_error = NULL, updated_at = now()
           WHERE id = ${row.id}::uuid`);
        r.sent += 1;
        continue;
      }
      if (d.action === "RETRY") {
        await withSystemContext((tx) => tx.$executeRaw`
          UPDATE clinical_core.notification_outbox SET status = 'RETRY', attempts = ${d.attempts}::smallint, next_attempt_at = ${d.nextAttemptAt}::timestamptz,
                 last_error = ${d.error}, updated_at = now()
           WHERE id = ${row.id}::uuid`);
        continue;
      }
      fallback = { attempts: d.attempts, wamid: d.wamid, error: d.error, incident: d.incident };
    } else if (row.primary_channel === "WHATSAPP") {
      // Sin teléfono registrado: el correo es el canal disponible (no es incidencia).
      fallback = { attempts: row.attempts, wamid: null, error: "Sin teléfono para WhatsApp", incident: null };
    }

    const mail = await sendEmailFallback(email, row, contact);
    const viaFallback = fallback !== null;
    await withSystemContext(async (tx) => {
      if (fallback?.incident) {
        await logIncident(tx, fallback.incident, row.id, `${row.trigger_type}: ${fallback.error ?? ""}`);
      }
      if (mail.ok) {
        await tx.$executeRaw`
          UPDATE clinical_core.notification_outbox
             SET status = ${viaFallback ? "FALLBACK_SENT" : "SENT"}, attempts = ${fallback?.attempts ?? row.attempts}::smallint,
                 wamid = ${fallback?.wamid ?? null}, email_sent_at = now(), last_error = ${fallback?.error ?? null}, updated_at = now()
           WHERE id = ${row.id}::uuid`;
      } else {
        await logIncident(tx, mail.incident, row.id, `${row.trigger_type}: ${mail.error}`);
        await tx.$executeRaw`
          UPDATE clinical_core.notification_outbox
             SET status = 'FAILED', attempts = ${fallback?.attempts ?? row.attempts}::smallint, wamid = ${fallback?.wamid ?? null},
                 last_error = ${`${fallback?.error ? `${fallback.error} | ` : ""}${mail.error}`.slice(0, 300)}, updated_at = now()
           WHERE id = ${row.id}::uuid`;
      }
    });
    if (mail.ok) r.sent += 1;
    else if (mail.incident === "NO_CONTACT") r.noContact += 1;
    else r.failed += 1;
  }
  return r;
}

/**
 * Falla de entrega informada por el webhook de Meta para un mensaje que ya
 * tenía wamid: no se reintenta por WhatsApp; respaldo por correo e incidencia.
 * Idempotente: solo actúa sobre registros en estado SENT sin correo enviado.
 */
export async function handleWhatsAppDeliveryFailure(wamid: string, detail: string, email: EmailSender = defaultEmail()): Promise<boolean> {
  const found = await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      UPDATE clinical_core.notification_outbox SET last_error = ${`Entrega fallida: ${detail}`.slice(0, 300)}, updated_at = now()
       WHERE wamid = ${wamid} AND status = 'SENT' AND email_sent_at IS NULL
      RETURNING id, ref_id, trigger_type, patient_id, recipient_user_id, primary_channel, params, attempts`;
    const row = rows[0];
    if (!row) return null;
    const contact = (await contactsOf(tx, row.patient_id)).find((c) => c.user_id === row.recipient_user_id);
    await logIncident(tx, "WHATSAPP_PERMANENT_ERROR", row.id, `${row.trigger_type}: entrega fallida (${detail})`);
    return { row, contact };
  });
  if (!found) return false;
  const mail = await sendEmailFallback(email, found.row, found.contact);
  await withSystemContext(async (tx) => {
    if (mail.ok) {
      await tx.$executeRaw`UPDATE clinical_core.notification_outbox SET status = 'FALLBACK_SENT', email_sent_at = now(), updated_at = now() WHERE id = ${found.row.id}::uuid`;
    } else {
      await logIncident(tx, mail.incident, found.row.id, `${found.row.trigger_type}: ${mail.error}`);
      await tx.$executeRaw`UPDATE clinical_core.notification_outbox SET status = 'FAILED', updated_at = now() WHERE id = ${found.row.id}::uuid`;
    }
  });
  return true;
}

/* -------------------------------------------------------------------------- */
/* Liquidaciones                                                              */
/* -------------------------------------------------------------------------- */

/** Liquida al especialista las cancelaciones tardías aún sin línea (idempotente). */
export async function runLateCancelSettlements(now = new Date()): Promise<JobResult> {
  const r: JobResult = { job: "LATE_CANCEL_SETTLEMENT", claimed: 0, sent: 0, failed: 0, noContact: 0 };
  await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM clinical_core.appointments a
       WHERE a.status = 'CANCELLED_LATE'
         AND a.cancelled_at > ${new Date(now.getTime() - 45 * 86_400_000)}::timestamptz
         AND NOT EXISTS (SELECT 1 FROM billing.specialist_settlement_lines l WHERE l.idempotency_key = 'settle:appt:' || a.id::text)
       ORDER BY a.cancelled_at LIMIT 500`;
    r.claimed = rows.length;
    for (const a of rows) {
      const s = await settleAppointment(tx, a.id, now);
      if (s.settlementId) r.sent += 1;
      else r.failed += 1;
    }
  });
  return r;
}

/**
 * Libera las liquidaciones retenidas (HELD) cuyo plan ya recaudó lo suficiente
 * (cuota PAT recuperada o contracargo revertido). Orden FIFO por plan; la línea
 * entra al período del mes en que se libera.
 */
export async function runReleaseHeldSettlements(): Promise<JobResult> {
  const r: JobResult = { job: "RELEASE_HELD", claimed: 0, sent: 0, failed: 0, noContact: 0 };
  await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ settlement_id: string }[]>`SELECT settlement_id FROM billing.release_held_settlements()`;
    r.claimed = rows.length;
    r.sent = rows.length;
  });
  return r;
}

export const jobs = {
  reminders: () => runAppointmentReminders(),
  rom: () => runRomDispatch(),
  inactivity: () => runInactivityAlerts(),
  "rx-expiry": () => runPrescriptionExpiryAlerts(),
  outbox: () => runOutboxDispatch(),
  "late-cancel": () => runLateCancelSettlements(),
  "release-held": () => runReleaseHeldSettlements(),
} as const;
export type JobName = keyof typeof jobs;
