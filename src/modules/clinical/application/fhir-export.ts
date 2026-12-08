/**
 * Exportación HL7 FHIR R4 (perfiles Core-CL) de la ficha de un paciente.
 *
 * Usos:
 *  1. Interoperabilidad: el profesional tratante o el director médico
 *     descargan el Bundle (por ejemplo, para una derivación).
 *  2. Derechos ARCOP de acceso y portabilidad: el director médico genera el
 *     Bundle, se guarda cifrado en arcop_requests.export_enc y el paciente
 *     (o su representante) lo descarga desde su portal.
 *
 * Solo se exportan evoluciones firmadas: los borradores no son parte de la ficha.
 */
import type { Prisma } from "@/generated/prisma/client";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher, sha256Hex } from "@/lib/security/crypto";
import { appendAudit } from "@/modules/audit/application/append";
import { addendumAad, noteAad, formatLabel, type NoteFormat } from "../domain/notes";
import { diagnosisAad } from "../domain/diagnoses";
import { prescriptionAad, type PrescriptionInput } from "../domain/prescriptions";
import { practitionerDirectory } from "./directory";
import { buildFhirBundle, checkBundle, type FhirExportInput } from "../domain/fhir";

export class FhirExportError extends Error {
  constructor(readonly code: "NOT_FOUND" | "INVALID_BUNDLE" | "NOT_EXPORTABLE" | "ALREADY_CLOSED" | "NO_EXPORT") {
    super(code);
  }
}

export const arcopExportAad = (arcopId: string) => `arcop_requests.export_enc:${arcopId}`;

/** Texto legible de una evolución para DocumentReference (el contenido estructurado viaja como texto plano). */
export function noteToText(format: NoteFormat, content: Record<string, unknown>): string {
  const lines: string[] = [formatLabel[format]];
  for (const [k, v] of Object.entries(content)) {
    if (v === null || v === undefined || v === "") continue;
    const value = Array.isArray(v)
      ? v.map((x) => (typeof x === "object" ? Object.values(x as object).join(": ") : String(x))).join("; ")
      : typeof v === "object" ? JSON.stringify(v) : String(v);
    lines.push(`${k}: ${value}`);
  }
  return lines.join("\n");
}

/** Reúne la ficha con el contexto RLS vigente y descifra lo necesario. */
async function collect(tx: Prisma.TransactionClient, patientId: string): Promise<FhirExportInput> {
  const p = await tx.patient.findUnique({ where: { id: patientId } });
  if (!p) throw new FhirExportError("NOT_FOUND");
  const [appointments, diagnoses, rom, prescriptions, consents, notes] = await Promise.all([
    tx.appointment.findMany({ where: { patientId }, orderBy: { startsAt: "asc" } }),
    tx.diagnosis.findMany({ where: { patientId }, orderBy: { recordedAt: "asc" } }),
    tx.romAssessment.findMany({ where: { patientId, status: "COMPLETED", totalScore: { not: null } }, orderBy: { completedAt: "asc" } }),
    tx.prescription.findMany({ where: { patientId }, orderBy: { issuedAt: "asc" } }),
    tx.consent.findMany({ where: { patientId }, include: { template: { select: { version: true } } }, orderBy: { createdAt: "asc" } }),
    tx.clinicalNote.findMany({ where: { patientId, status: "SIGNED" }, include: { addenda: { orderBy: { signedAt: "asc" } } }, orderBy: { signedAt: "asc" } }),
  ]);
  const practitionerIds = new Set<string>([
    ...appointments.map((a) => a.practitionerId),
    ...prescriptions.map((r) => r.practitionerId),
    ...notes.map((n) => n.authorId),
    ...notes.flatMap((n) => n.addenda.map((a) => a.authorId)),
  ]);
  const practitioners = await practitionerDirectory(tx, [...practitionerIds]);
  // RUN del profesional para el slice run de CorePrestadorCl (solo clínicos, dirección médica o SYSTEM).
  const runRows = practitioners.length
    ? await tx.$queryRaw<{ practitioner_id: string; user_id: string; rut_enc: Uint8Array }[]>`
        SELECT * FROM clinical_core.practitioner_run_enc(${practitioners.map((x) => x.id)}::uuid[])`
    : [];

  const c = fieldCipher();
  const runs = new Map<string, string>();
  for (const r of runRows) runs.set(r.practitioner_id, await c.decryptString(Buffer.from(r.rut_enc), `users.rut_enc:${r.user_id}`));
  const signedRx = prescriptions.length
    ? new Set((await tx.prescriptionSignature.findMany({ where: { prescriptionId: { in: prescriptions.map((r) => r.id) } }, select: { prescriptionId: true } })).map((x) => x.prescriptionId))
    : new Set<string>();
  return {
    generatedAt: new Date(),
    patient: {
      id: p.id,
      run: await c.decryptString(p.rutEnc, `patients.rut_enc:${p.id}`),
      fullName: await c.decryptString(p.fullNameEnc, `patients.full_name_enc:${p.id}`),
      birthDate: p.birthDate.toISOString().slice(0, 10),
      sexAtBirth: p.sexAtBirth,
      region: p.region,
      commune: p.commune,
      insurance: p.insurance,
    },
    practitioners: practitioners.map((x) => ({ id: x.id, name: x.displayName, rnpi: x.rnpi, run: runs.get(x.id) ?? null, profession: x.profession })),
    encounters: appointments.map((a) => ({
      id: a.id, practitionerId: a.practitionerId, status: a.status, modality: a.modality,
      serviceKind: a.serviceKind, startsAt: a.startsAt, endsAt: a.endsAt,
    })),
    conditions: await Promise.all(
      diagnoses.map(async (d) => ({
        id: d.id, system: d.system as "ICD10" | "DSM5TR", code: d.code,
        label: await c.decryptString(d.labelEnc, diagnosisAad(p.id)),
        recordedAt: d.recordedAt, resolvedAt: d.resolvedAt,
      })),
    ),
    observations: rom.map((r) => ({
      id: r.id, instrument: r.instrument, total: r.totalScore as number,
      sessionNumber: r.sessionNumber, completedAt: r.completedAt ?? r.sentAt ?? new Date(0),
    })),
    medications: await Promise.all(
      prescriptions.map(async (r) => ({
        id: r.id, practitionerId: r.practitionerId, kind: r.kind as "SIMPLE" | "RETAINED" | "CHEQUE", issuedAt: r.issuedAt,
        validUntil: r.validUntil ? r.validUntil.toISOString().slice(0, 10) : null, isPermanent: r.isPermanent, signed: signedRx.has(r.id),
        verificationCode: r.verificationCode,
        items: JSON.parse(await c.decryptString(r.itemsEnc, prescriptionAad(p.id))) as PrescriptionInput["items"],
      })),
    ),
    consents: consents.map((x) => ({
      id: x.id, status: x.status, signerRole: x.signerRole, templateVersion: x.template.version,
      signedAt: x.signedAt, revokedAt: x.revokedAt,
    })),
    documents: await Promise.all(
      notes.map(async (n) => {
        const parsed = JSON.parse(await c.decryptString(n.contentEnc, noteAad(p.id))) as { format: NoteFormat; content: Record<string, unknown> };
        return {
          id: n.id, practitionerId: n.authorId, title: formatLabel[parsed.format],
          signedAt: n.signedAt ?? n.createdAt, text: noteToText(parsed.format, parsed.content), sha256: n.contentSha256,
          encounterId: n.appointmentId,
          addenda: await Promise.all(
            n.addenda.map(async (a) => ({
              id: a.id, practitionerId: a.authorId, signedAt: a.signedAt,
              text: await c.decryptString(a.contentEnc, addendumAad(p.id)), sha256: a.contentSha256,
            })),
          ),
        };
      }),
    ),
  };
}

function finalize(input: FhirExportInput) {
  const bundle = buildFhirBundle(input);
  const problems = checkBundle(bundle);
  if (problems.length) throw new FhirExportError("INVALID_BUNDLE");
  const json = JSON.stringify(bundle, null, 2);
  return { bundle, json, sha256: sha256Hex(json) };
}

/** Bundle para el equipo tratante o el director médico (RLS decide si puede leer la ficha). */
export async function exportPatientBundle(ctx: RlsContext & { userId: string }, patientId: string, ipHash?: string | null) {
  return withRlsContext(
    ctx,
    async (tx) => {
      const input = await collect(tx, patientId);
      const out = finalize(input);
      await appendAudit(tx, {
        module: "CLINICAL", action: "FHIR_EXPORTED", entityType: "patient", entityId: patientId, ipHash,
        afterHash: out.sha256, metadata: { resources: (out.bundle.entry as unknown[]).length },
      });
      return out;
    },
    { timeoutMs: 30_000 },
  );
}

/* -------------------------------------------------------------------------- */
/* ARCOP: bandeja del director médico                                          */
/* -------------------------------------------------------------------------- */

export async function listArcopInbox(ctx: RlsContext & { userId: string }) {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.arcopRequest.findMany({
      where: { status: { in: ["RECEIVED", "IN_REVIEW"] } },
      orderBy: { dueAt: "asc" },
      take: 200,
      include: { patient: { select: { fullNameEnc: true } } },
    }),
  );
  const c = fieldCipher();
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id, patientId: r.patientId, kind: r.kind, status: r.status, detail: r.detail, dueAt: r.dueAt, createdAt: r.createdAt,
      patientName: await c.decryptString(r.patient.fullNameEnc, `patients.full_name_enc:${r.patientId}`),
      overdue: r.dueAt.getTime() < Date.now(),
    })),
  );
}

/**
 * Responde una solicitud ARCOP. Para ACCESS y PORTABILITY genera el Bundle y
 * lo deja cifrado para descarga del titular. El resto (rectificación,
 * oposición, supresión administrativa) se registra con la nota de respuesta.
 */
export async function resolveArcop(
  ctx: RlsContext & { userId: string },
  arcopId: string,
  decision: { status: "IN_REVIEW" | "FULFILLED" | "PARTIALLY_FULFILLED"; responseNote: string },
  ipHash?: string | null,
) {
  return withRlsContext(
    ctx,
    async (tx) => {
      const r = await tx.arcopRequest.findUnique({ where: { id: arcopId } });
      if (!r) throw new FhirExportError("NOT_FOUND");
      if (!["RECEIVED", "IN_REVIEW"].includes(r.status)) throw new FhirExportError("ALREADY_CLOSED");
      let exportEnc: Uint8Array<ArrayBuffer> | undefined;
      let exportSha256: string | undefined;
      if (decision.status !== "IN_REVIEW" && (r.kind === "ACCESS" || r.kind === "PORTABILITY")) {
        const out = finalize(await collect(tx, r.patientId));
        exportEnc = await fieldCipher().encrypt(out.json, arcopExportAad(r.id));
        exportSha256 = out.sha256;
      }
      await tx.arcopRequest.update({
        where: { id: arcopId },
        data: { status: decision.status, responseNote: decision.responseNote, ...(exportEnc ? { exportEnc, exportSha256 } : {}) },
      });
      await appendAudit(tx, {
        module: "SECURITY_ACCESS", action: `ARCOP_${decision.status}`, entityType: "arcop_request", entityId: arcopId, ipHash,
        afterHash: exportSha256 ?? null, metadata: { kind: r.kind, withExport: !!exportEnc },
      });
      return { id: arcopId, status: decision.status, exportSha256: exportSha256 ?? null };
    },
    { timeoutMs: 30_000 },
  );
}

/** Descarga del titular (paciente o representante). RLS limita a sus propias solicitudes. */
export async function downloadArcopExport(ctx: RlsContext & { userId: string }, arcopId: string, ipHash?: string | null) {
  const row = await withRlsContext(ctx, async (tx) => {
    const r = await tx.arcopRequest.findUnique({ where: { id: arcopId }, select: { id: true, patientId: true, exportEnc: true, exportSha256: true } });
    if (!r) throw new FhirExportError("NOT_FOUND");
    if (!r.exportEnc || !r.exportSha256) throw new FhirExportError("NO_EXPORT");
    await appendAudit(tx, { module: "SECURITY_ACCESS", action: "ARCOP_EXPORT_DOWNLOADED", entityType: "arcop_request", entityId: arcopId, ipHash });
    return r;
  });
  const json = await fieldCipher().decryptString(row.exportEnc as Uint8Array, arcopExportAad(row.id));
  if (sha256Hex(json) !== row.exportSha256) throw new FhirExportError("INVALID_BUNDLE");
  return { json, sha256: row.exportSha256, patientId: row.patientId };
}
