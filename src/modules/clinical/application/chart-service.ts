/**
 * Ficha clínica única (DS 41). Todo corre con el contexto RLS del profesional:
 * la base solo entrega fichas con relación de cuidado activa (o al director
 * médico) y bloquea la edición de evoluciones firmadas.
 */
import { randomUUID } from "node:crypto";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import type { Prisma } from "@/generated/prisma/client";
import { appendAudit } from "@/modules/audit/application/append";
import { ageYears } from "@/modules/patient-portal/application/consent-service";
import { buildCamino, type CaminoSeries, type RomInstrument } from "@/modules/patient-portal/domain/rom";
import { clinicalRecord, privacy } from "@/config/koinonos.config";
import {
  AddendumInput, addendumAad, contentSha256, isSignable, NoteInput, noteAad, type NoteFormat,
} from "../domain/notes";
import { DiagnosisInput, diagnosisAad } from "../domain/diagnoses";
import { directoryNames, practitionerDirectory } from "./directory";
import {
  CertificateInput, certificateAad, PrescriptionInput, chileToday, prescriptionAad, prescriptionDocument, prescriptionRequiresFea,
  prescriptionState, resolvePrescriptionValidity, type PrescriptionKind, type PrescriptionState,
  PsychometricInput, psychometricAad, verificationCode,
} from "../domain/prescriptions";
import { feaProvider } from "@/lib/fea/provider";

export type ClinicianCtx = RlsContext & { userId: string };

export class ChartError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND" | "NOT_PRACTITIONER" | "NOT_DRAFT" | "NOT_SIGNABLE" | "NOT_SIGNED"
      | "CANNOT_PRESCRIBE" | "RNPI_REQUIRED" | "APPOINTMENT_MISMATCH" | "ALERT_TRANSITION"
      | "FEA_NOT_REQUIRED" | "ALREADY_SIGNED",
  ) {
    super(code);
  }
}

const cipher = () => fieldCipher();

/** Profesional del usuario autenticado (la base lo vuelve a verificar con ctx_practitioner_id). */
export async function practitionerFor(tx: Prisma.TransactionClient, userId: string) {
  const p = await tx.practitioner.findUnique({
    where: { userId },
    select: { id: true, profession: true, rnpiNumber: true, rnpiVerifiedAt: true, canPrescribe: true, isActive: true, acceptsMinors: true, joinedAt: true },
  });
  if (!p || !p.isActive) throw new ChartError("NOT_PRACTITIONER");
  return p;
}

async function decryptName(id: string, enc: Uint8Array) {
  return cipher().decryptString(enc, `patients.full_name_enc:${id}`);
}

/* -------------------------------------------------------------------------- */
/* Lista de pacientes del equipo de cuidado                                    */
/* -------------------------------------------------------------------------- */

export interface CarePatient {
  id: string;
  fullName: string;
  age: number;
  insurance: string;
  isLead: boolean;
  openAlerts: number;
  nextAppointment: Date | null;
}

export async function listCarePatients(ctx: ClinicianCtx): Promise<CarePatient[]> {
  const rows = await withRlsContext(ctx, async (tx) => {
    const pr = await practitionerFor(tx, ctx.userId);
    const director = ctx.role === "MEDICAL_DIRECTOR";
    return tx.patient.findMany({
      where: director ? {} : { careTeam: { some: { practitionerId: pr.id, endedAt: null } } },
      select: {
        id: true, fullNameEnc: true, birthDate: true, insurance: true,
        careTeam: { where: { practitionerId: pr.id, endedAt: null }, select: { isLead: true } },
        alerts: { where: { status: { not: "RESOLVED" } }, select: { id: true } },
        appointments: {
          where: { startsAt: { gte: new Date() }, status: { in: ["SCHEDULED", "CONFIRMED"] } },
          orderBy: { startsAt: "asc" }, take: 1, select: { startsAt: true },
        },
      },
      take: 500,
    });
  });
  const out = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      fullName: await decryptName(r.id, r.fullNameEnc),
      age: ageYears(r.birthDate),
      insurance: r.insurance,
      isLead: r.careTeam[0]?.isLead ?? false,
      openAlerts: r.alerts.length,
      nextAppointment: r.appointments[0]?.startsAt ?? null,
    })),
  );
  return out.sort((a, b) => b.openAlerts - a.openAlerts || a.fullName.localeCompare(b.fullName, "es"));
}

/* -------------------------------------------------------------------------- */
/* Ficha completa                                                              */
/* -------------------------------------------------------------------------- */

export interface ChartNote {
  id: string;
  format: NoteFormat;
  status: "DRAFT" | "SIGNED";
  content: Record<string, unknown>;
  sha256: string;
  authorId: string;
  authorName: string;
  isMine: boolean;
  appointmentId: string | null;
  createdAt: Date;
  signedAt: Date | null;
  integrityOk: boolean;
  addenda: { id: string; text: string; authorName: string; signedAt: Date; integrityOk: boolean }[];
}

export interface Chart {
  patient: { id: string; fullName: string; rutMasked: string; age: number; birthDate: string; insurance: string; isapreName: string | null; commune: string | null; isMinor: boolean; retentionUntil: string | null };
  me: { practitionerId: string; canPrescribe: boolean; rnpi: string | null; rnpiVerified: boolean };
  consentComplete: boolean;
  alerts: { id: string; reason: string; instrument: string; baseline: number | null; current: number; status: string; createdAt: Date }[];
  incidents: { id: string; kind: string; createdAt: Date; emergencyLineClicked: string | null }[];
  camino: CaminoSeries[];
  diagnoses: { id: string; system: string; code: string; label: string; isPrimary: boolean; recordedAt: Date; resolvedAt: Date | null }[];
  notes: ChartNote[];
  prescriptions: {
    id: string; kind: PrescriptionKind; issuedAt: Date; validUntil: string | null; isPermanent: boolean; validDays: number;
    state: PrescriptionState; verificationCode: string; items: PrescriptionInput["items"]; prescriberName: string; isMine: boolean;
  }[];
  certificates: { id: string; kind: string; issuedAt: Date; verificationCode: string; body: string; authorName: string }[];
  psychometric: { id: string; instrument: string; administeredAt: Date; scores: PsychometricInput["scores"]; interpretation: string }[];
  appointments: { id: string; startsAt: Date; endsAt: Date; status: string; serviceKind: string; modality: string; sessionNumber: number; practitionerName: string; isMine: boolean }[];
}

function maskRut(rut: string): string {
  const clean = rut.replace(/[.\s-]/g, "");
  return `••.•••.${clean.slice(-4, -1)}-${clean.slice(-1)}`;
}

export async function getChart(ctx: ClinicianCtx, patientId: string, ipHash?: string | null): Promise<Chart> {
  const data = await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const patient = await tx.patient.findUnique({ where: { id: patientId } });
    if (!patient) throw new ChartError("NOT_FOUND");
    const [alerts, incidents, rom, diagnoses, notes, prescriptions, certificates, psychometric, appointments, consents] = await Promise.all([
      tx.earlyWarningAlert.findMany({ where: { patientId, status: { not: "RESOLVED" } }, orderBy: { createdAt: "desc" } }),
      tx.safetyIncident.findMany({ where: { patientId }, orderBy: { createdAt: "desc" }, take: 20 }),
      tx.romAssessment.findMany({ where: { patientId, status: "COMPLETED" }, select: { instrument: true, sessionNumber: true, totalScore: true } }),
      tx.diagnosis.findMany({ where: { patientId }, orderBy: [{ resolvedAt: "asc" }, { recordedAt: "desc" }] }),
      tx.clinicalNote.findMany({
        where: { patientId, OR: [{ status: "SIGNED" }, { authorId: me.id }] },
        orderBy: { createdAt: "desc" },
        include: { addenda: { orderBy: { signedAt: "asc" } } },
        take: 200,
      }),
      tx.prescription.findMany({ where: { patientId }, orderBy: { issuedAt: "desc" }, take: 50 }).then(async (rx) => {
        const signed = rx.length
          ? await tx.prescriptionSignature.findMany({ where: { prescriptionId: { in: rx.map((r) => r.id) } }, select: { prescriptionId: true } })
          : [];
        const set = new Set(signed.map((x) => x.prescriptionId));
        return rx.map((r) => ({ ...r, signed: set.has(r.id) }));
      }),
      tx.certificate.findMany({ where: { patientId }, orderBy: { issuedAt: "desc" }, take: 50 }),
      tx.psychometricTest.findMany({ where: { patientId }, orderBy: { administeredAt: "desc" }, take: 50 }),
      tx.appointment.findMany({ where: { patientId }, orderBy: { startsAt: "desc" }, take: 40 }),
      tx.consent.findMany({ where: { patientId, status: "SIGNED" }, select: { signerRole: true } }),
    ]);
    const authorIds = new Set<string>([
      ...notes.map((n) => n.authorId), ...notes.flatMap((n) => n.addenda.map((a) => a.authorId)),
      ...prescriptions.map((p) => p.practitionerId), ...certificates.map((c) => c.practitionerId), ...appointments.map((a) => a.practitionerId),
    ]);
    const authors = await practitionerDirectory(tx, [...authorIds]);
    await appendAudit(tx, { module: "CLINICAL", action: "CHART_VIEWED", entityType: "patient", entityId: patientId, ipHash });
    return { me, patient, alerts, incidents, rom, diagnoses, notes, prescriptions, certificates, psychometric, appointments, consents, authors };
  });

  const c = cipher();
  const p = data.patient;
  const name = directoryNames(data.authors);
  const isMinor = ageYears(p.birthDate) < privacy.minorAssentRequiredUnderAge;
  const signedRoles = new Set(data.consents.map((x) => x.signerRole));
  const consentComplete = isMinor ? signedRoles.has("LEGAL_REPRESENTATIVE") && signedRoles.has("MINOR_ASSENT") : signedRoles.has("PATIENT");

  const notes: ChartNote[] = await Promise.all(
    data.notes.map(async (n) => {
      const parsed = JSON.parse(await c.decryptString(n.contentEnc, noteAad(p.id))) as { format: NoteFormat; content: Record<string, unknown> };
      return {
        id: n.id,
        format: n.format as NoteFormat,
        status: n.status,
        content: parsed.content,
        sha256: n.contentSha256,
        authorId: n.authorId,
        authorName: name.get(n.authorId) ?? "Profesional",
        isMine: n.authorId === data.me.id,
        appointmentId: n.appointmentId,
        createdAt: n.createdAt,
        signedAt: n.signedAt,
        integrityOk: contentSha256(parsed) === n.contentSha256,
        addenda: await Promise.all(
          n.addenda.map(async (a) => {
            const text = await c.decryptString(a.contentEnc, addendumAad(p.id));
            return { id: a.id, text, authorName: name.get(a.authorId) ?? "Profesional", signedAt: a.signedAt, integrityOk: contentSha256({ text }) === a.contentSha256 };
          }),
        ),
      };
    }),
  );

  return {
    patient: {
      id: p.id,
      fullName: await c.decryptString(p.fullNameEnc, `patients.full_name_enc:${p.id}`),
      rutMasked: maskRut(await c.decryptString(p.rutEnc, `patients.rut_enc:${p.id}`)),
      age: ageYears(p.birthDate),
      birthDate: p.birthDate.toISOString().slice(0, 10),
      insurance: p.insurance,
      isapreName: p.isapreName,
      commune: p.commune,
      isMinor,
      retentionUntil: p.retentionUntil?.toISOString().slice(0, 10) ?? null,
    },
    me: { practitionerId: data.me.id, canPrescribe: data.me.canPrescribe, rnpi: data.me.rnpiNumber, rnpiVerified: !!data.me.rnpiVerifiedAt },
    consentComplete,
    alerts: data.alerts.map((a) => ({ id: a.id, reason: a.reason, instrument: a.instrument, baseline: a.baseline, current: a.current, status: a.status, createdAt: a.createdAt })),
    incidents: data.incidents.map((i) => ({ id: i.id, kind: i.kind, createdAt: i.createdAt, emergencyLineClicked: i.emergencyLineClicked })),
    camino: buildCamino(data.rom.filter((r) => r.instrument !== "PHQ4").map((r) => ({ instrument: r.instrument as RomInstrument, sessionNumber: r.sessionNumber, totalScore: r.totalScore }))),
    diagnoses: await Promise.all(
      data.diagnoses.map(async (d) => ({
        id: d.id, system: d.system, code: d.code, label: await c.decryptString(d.labelEnc, diagnosisAad(p.id)),
        isPrimary: d.isPrimary, recordedAt: d.recordedAt, resolvedAt: d.resolvedAt,
      })),
    ),
    notes,
    prescriptions: await Promise.all(
      data.prescriptions.map(async (r) => ({
        id: r.id, kind: r.kind as PrescriptionKind, issuedAt: r.issuedAt, validUntil: r.validUntil ? r.validUntil.toISOString().slice(0, 10) : null,
        isPermanent: r.isPermanent, validDays: r.validDays,
        state: prescriptionState({ kind: r.kind as PrescriptionKind, signed: r.signed, validUntil: r.validUntil ? r.validUntil.toISOString().slice(0, 10) : null }, chileToday()),
        verificationCode: r.verificationCode,
        items: JSON.parse(await c.decryptString(r.itemsEnc, prescriptionAad(p.id))) as PrescriptionInput["items"],
        prescriberName: name.get(r.practitionerId) ?? "Profesional",
        isMine: r.practitionerId === data.me.id,
      })),
    ),
    certificates: await Promise.all(
      data.certificates.map(async (r) => ({
        id: r.id, kind: r.kind, issuedAt: r.issuedAt, verificationCode: r.verificationCode,
        body: await c.decryptString(r.bodyEnc, certificateAad(p.id)), authorName: name.get(r.practitionerId) ?? "Profesional",
      })),
    ),
    psychometric: await Promise.all(
      data.psychometric.map(async (t) => {
        const v = JSON.parse(await c.decryptString(t.scoresEnc, psychometricAad(p.id))) as { scores: PsychometricInput["scores"]; interpretation: string };
        return { id: t.id, instrument: t.instrument, administeredAt: t.administeredAt, scores: v.scores, interpretation: v.interpretation };
      }),
    ),
    appointments: data.appointments.map((a) => ({
      id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, status: a.status, serviceKind: a.serviceKind, modality: a.modality,
      sessionNumber: a.sessionNumber, practitionerName: name.get(a.practitionerId) ?? "Profesional", isMine: a.practitionerId === data.me.id,
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Evoluciones y adendas                                                       */
/* -------------------------------------------------------------------------- */

async function encryptNote(patientId: string, note: NoteInput) {
  const payload = { format: note.format, content: note.content };
  return {
    enc: await cipher().encrypt(JSON.stringify(payload), noteAad(patientId)),
    sha: contentSha256(payload),
  };
}

/** Crea una evolución en borrador (o firmada de inmediato si sign = true). */
export async function createNote(
  ctx: ClinicianCtx,
  patientId: string,
  raw: unknown,
  opts: { appointmentId?: string | null; sign?: boolean } = {},
): Promise<{ id: string; status: "DRAFT" | "SIGNED" }> {
  const note = NoteInput.parse(raw);
  if (opts.sign && !isSignable(note)) throw new ChartError("NOT_SIGNABLE");
  const id = randomUUID();
  const e = await encryptNote(patientId, note);
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    if (opts.appointmentId) {
      const a = await tx.appointment.findUnique({ where: { id: opts.appointmentId }, select: { patientId: true, practitionerId: true } });
      if (!a || a.patientId !== patientId || a.practitionerId !== me.id) throw new ChartError("APPOINTMENT_MISMATCH");
    }
    const status = opts.sign ? "SIGNED" : "DRAFT";
    const episode = await tx.careEpisode.findFirst({ where: { patientId, status: "OPEN" }, select: { id: true } });
    await tx.clinicalNote.create({
      data: {
        id, patientId, authorId: me.id, appointmentId: opts.appointmentId ?? null, episodeId: episode?.id ?? null, format: note.format, status,
        contentEnc: e.enc, contentSha256: e.sha, keyVersion: keyVersionOf(e.enc),
      },
    });
    await appendAudit(tx, {
      module: "CLINICAL", action: opts.sign ? "NOTE_SIGNED" : "NOTE_DRAFTED", entityType: "clinical_note", entityId: id,
      afterHash: e.sha, metadata: { format: note.format, appointmentId: opts.appointmentId ?? null },
    });
    return { id, status };
  });
}

function keyVersionOf(env: Uint8Array): number {
  return Buffer.from(env).readUInt16BE(1);
}

/** Reemplaza el contenido de un borrador propio. Una nota firmada no cambia (lo impide la base). */
export async function updateDraft(ctx: ClinicianCtx, noteId: string, raw: unknown): Promise<void> {
  const note = NoteInput.parse(raw);
  await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const n = await tx.clinicalNote.findUnique({ where: { id: noteId }, select: { patientId: true, authorId: true, status: true, contentSha256: true, format: true } });
    if (!n || n.authorId !== me.id) throw new ChartError("NOT_FOUND");
    if (n.status !== "DRAFT") throw new ChartError("NOT_DRAFT");
    const e = await encryptNote(n.patientId, note);
    await tx.clinicalNote.update({ where: { id: noteId }, data: { format: note.format, contentEnc: e.enc, contentSha256: e.sha, keyVersion: keyVersionOf(e.enc) } });
    await appendAudit(tx, { module: "CLINICAL", action: "NOTE_DRAFT_UPDATED", entityType: "clinical_note", entityId: noteId, beforeHash: n.contentSha256, afterHash: e.sha });
  });
}

/** Firma un borrador propio. Desde aquí queda inmutable (DS 41). */
export async function signNote(ctx: ClinicianCtx, noteId: string): Promise<void> {
  await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const n = await tx.clinicalNote.findUnique({ where: { id: noteId } });
    if (!n || n.authorId !== me.id) throw new ChartError("NOT_FOUND");
    if (n.status !== "DRAFT") throw new ChartError("NOT_DRAFT");
    const parsed = NoteInput.parse(JSON.parse(await cipher().decryptString(n.contentEnc, noteAad(n.patientId))));
    if (!isSignable(parsed)) throw new ChartError("NOT_SIGNABLE");
    await tx.clinicalNote.update({ where: { id: noteId }, data: { status: "SIGNED" } });
    await appendAudit(tx, { module: "CLINICAL", action: "NOTE_SIGNED", entityType: "clinical_note", entityId: noteId, afterHash: n.contentSha256 });
  });
}

export async function discardDraft(ctx: ClinicianCtx, noteId: string): Promise<void> {
  await withRlsContext(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT clinical_core.discard_draft_note(${noteId}::uuid) AS ok`;
    if (!rows[0]?.ok) throw new ChartError("NOT_FOUND");
    await appendAudit(tx, { module: "CLINICAL", action: "NOTE_DRAFT_DISCARDED", entityType: "clinical_note", entityId: noteId });
  });
}

/** Adenda firmada sobre una evolución firmada (append-only en la base). */
export async function addAddendum(ctx: ClinicianCtx, noteId: string, raw: unknown): Promise<string> {
  const { text } = AddendumInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const n = await tx.clinicalNote.findUnique({ where: { id: noteId }, select: { patientId: true, status: true } });
    if (!n) throw new ChartError("NOT_FOUND");
    if (n.status !== "SIGNED") throw new ChartError("NOT_SIGNED");
    const enc = await cipher().encrypt(text, addendumAad(n.patientId));
    const sha = contentSha256({ text });
    const id = randomUUID();
    await tx.clinicalAddendum.create({ data: { id, noteId, authorId: me.id, contentEnc: enc, contentSha256: sha, keyVersion: keyVersionOf(enc) } });
    await appendAudit(tx, { module: "CLINICAL", action: "ADDENDUM_SIGNED", entityType: "clinical_addendum", entityId: id, afterHash: sha, metadata: { noteId } });
    return id;
  });
}

/* -------------------------------------------------------------------------- */
/* Diagnósticos                                                                */
/* -------------------------------------------------------------------------- */

export async function addDiagnosis(ctx: ClinicianCtx, patientId: string, raw: unknown): Promise<string> {
  const d = DiagnosisInput.parse(raw);
  const labelEnc = await cipher().encrypt(d.label, diagnosisAad(patientId));
  return withRlsContext(ctx, async (tx) => {
    await practitionerFor(tx, ctx.userId);
    const id = randomUUID();
    if (d.isPrimary) {
      await tx.diagnosis.updateMany({ where: { patientId, isPrimary: true, resolvedAt: null }, data: { isPrimary: false } });
    }
    await tx.diagnosis.create({ data: { id, patientId, system: d.system, code: d.code, labelEnc, isPrimary: d.isPrimary, recordedBy: ctx.userId } });
    await appendAudit(tx, { module: "CLINICAL", action: "DIAGNOSIS_RECORDED", entityType: "diagnosis", entityId: id, metadata: { system: d.system, code: d.code } });
    return id;
  });
}

export async function resolveDiagnosis(ctx: ClinicianCtx, diagnosisId: string): Promise<void> {
  await withRlsContext(ctx, async (tx) => {
    await practitionerFor(tx, ctx.userId);
    const r = await tx.diagnosis.updateMany({ where: { id: diagnosisId, resolvedAt: null }, data: { resolvedAt: new Date(), isPrimary: false } });
    if (r.count !== 1) throw new ChartError("NOT_FOUND");
    await appendAudit(tx, { module: "CLINICAL", action: "DIAGNOSIS_RESOLVED", entityType: "diagnosis", entityId: diagnosisId });
  });
}

/* -------------------------------------------------------------------------- */
/* Receta, certificado y pruebas psicométricas                                 */
/* -------------------------------------------------------------------------- */

export async function issuePrescription(ctx: ClinicianCtx, patientId: string, raw: unknown) {
  const input = PrescriptionInput.parse(raw);
  const itemsEnc = await cipher().encrypt(JSON.stringify(input.items), prescriptionAad(patientId));
  const out = await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    if (!me.canPrescribe) throw new ChartError("CANNOT_PRESCRIBE");
    if (!me.rnpiNumber || !me.rnpiVerifiedAt) throw new ChartError("RNPI_REQUIRED");
    const id = randomUUID();
    const issuedAt = new Date();
    const code = verificationCode();
    const validity = resolvePrescriptionValidity(input);
    // valid_until lo fija el trigger set_prescription_validity (hora de Chile); el CHECK
    // prescription_validity rechaza cualquier vigencia fuera de la regla aprobada.
    const created = await tx.prescription.create({
      data: { id, patientId, practitionerId: me.id, kind: input.kind, itemsEnc, verificationCode: code, issuedAt, validDays: validity.validDays, isPermanent: validity.isPermanent },
      select: { validUntil: true },
    });
    const validUntil = created.validUntil ? created.validUntil.toISOString().slice(0, 10) : null;
    await appendAudit(tx, {
      module: "CLINICAL", action: "PRESCRIPTION_ISSUED", entityType: "prescription", entityId: id,
      metadata: { kind: input.kind, items: input.items.length, validDays: validity.validDays, permanent: validity.isPermanent },
    });
    return { id, verificationCode: code, validUntil, isPermanent: validity.isPermanent };
  });
  const feaRequired = prescriptionRequiresFea(input.kind);
  // La solicitud de firma sale fuera de la transacción: si el proveedor falla, la receta
  // queda PENDIENTE_FEA (no es dispensable) y el médico puede reintentar la firma.
  const signing = feaRequired ? await startPrescriptionSigning(ctx, out.id).catch(() => null) : null;
  return { ...out, state: feaRequired ? ("PENDIENTE_FEA" as const) : ("VIGENTE" as const), signing };
}

/**
 * Envía la receta retenida o cheque al proveedor de firma electrónica avanzada.
 * Solo el médico que la emitió; la firma la registra el webhook del proveedor.
 */
export async function startPrescriptionSigning(ctx: ClinicianCtx, prescriptionId: string) {
  const rx = await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const r = await tx.prescription.findUnique({ where: { id: prescriptionId } });
    if (!r || r.practitionerId !== me.id) throw new ChartError("NOT_FOUND");
    if (!prescriptionRequiresFea(r.kind as PrescriptionKind)) throw new ChartError("FEA_NOT_REQUIRED");
    if (await tx.prescriptionSignature.findUnique({ where: { prescriptionId } })) throw new ChartError("ALREADY_SIGNED");
    return r;
  });
  const items = JSON.parse(await cipher().decryptString(rx.itemsEnc, prescriptionAad(rx.patientId))) as PrescriptionInput["items"];
  const doc = prescriptionDocument({
    id: rx.id, patientId: rx.patientId, practitionerId: rx.practitionerId, kind: rx.kind as PrescriptionKind, issuedAt: rx.issuedAt,
    validUntil: rx.validUntil ? rx.validUntil.toISOString().slice(0, 10) : null, verificationCode: rx.verificationCode, items,
  });
  return feaProvider().startSigning({ prescriptionId: rx.id, documentJson: doc.json, documentSha256: doc.sha256, signerUserId: ctx.userId });
}

export async function issueCertificate(ctx: ClinicianCtx, patientId: string, raw: unknown) {
  const input = CertificateInput.parse(raw);
  const bodyEnc = await cipher().encrypt(input.body, certificateAad(patientId));
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    if (!me.rnpiNumber || !me.rnpiVerifiedAt) throw new ChartError("RNPI_REQUIRED");
    const id = randomUUID();
    const code = verificationCode();
    await tx.certificate.create({ data: { id, patientId, practitionerId: me.id, kind: input.kind, bodyEnc, verificationCode: code } });
    await appendAudit(tx, { module: "CLINICAL", action: "CERTIFICATE_ISSUED", entityType: "certificate", entityId: id, metadata: { kind: input.kind } });
    return { id, verificationCode: code };
  });
}

export async function recordPsychometric(ctx: ClinicianCtx, patientId: string, raw: unknown) {
  const input = PsychometricInput.parse(raw);
  const instrument = input.instrument === "OTRO" ? (input.instrumentOther?.trim() || "Otro") : input.instrument;
  const scoresEnc = await cipher().encrypt(JSON.stringify({ scores: input.scores, interpretation: input.interpretation }), psychometricAad(patientId));
  return withRlsContext(ctx, async (tx) => {
    await practitionerFor(tx, ctx.userId);
    const id = randomUUID();
    await tx.psychometricTest.create({
      data: { id, patientId, instrument, administeredBy: ctx.userId, scoresEnc, administeredAt: new Date(`${input.administeredAt}T12:00:00Z`) },
    });
    await appendAudit(tx, { module: "CLINICAL", action: "PSYCHOMETRIC_RECORDED", entityType: "psychometric_test", entityId: id, metadata: { instrument } });
    return id;
  });
}

/* -------------------------------------------------------------------------- */
/* Alertas tempranas                                                           */
/* -------------------------------------------------------------------------- */

export async function listOpenAlerts(ctx: ClinicianCtx) {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.earlyWarningAlert.findMany({
      where: { status: { not: "RESOLVED" } },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { patient: { select: { id: true, fullNameEnc: true } } },
    }),
  );
  return Promise.all(
    rows.map(async (a) => ({
      id: a.id, reason: a.reason, instrument: a.instrument, baseline: a.baseline, current: a.current, status: a.status, createdAt: a.createdAt,
      patientId: a.patient.id, patientName: await decryptName(a.patient.id, a.patient.fullNameEnc),
    })),
  );
}

export async function updateAlert(ctx: ClinicianCtx, alertId: string, status: "ACKNOWLEDGED" | "RESOLVED"): Promise<void> {
  await withRlsContext(ctx, async (tx) => {
    const a = await tx.earlyWarningAlert.findUnique({ where: { id: alertId }, select: { status: true } });
    if (!a) throw new ChartError("NOT_FOUND");
    if (a.status === "RESOLVED" || (a.status === "ACKNOWLEDGED" && status === "ACKNOWLEDGED")) throw new ChartError("ALERT_TRANSITION");
    await tx.earlyWarningAlert.update({ where: { id: alertId }, data: { status } });
    await appendAudit(tx, { module: "ROM", action: `ALERT_${status}`, entityType: "early_warning_alert", entityId: alertId });
  });
}

export const clinicalLimits = clinicalRecord;
