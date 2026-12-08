/**
 * Casos de uso del Portal Paciente. Todo corre con el contexto RLS del
 * usuario: la base decide qué fichas ve (la propia o la del NNA representado).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher, lookupHash } from "@/lib/security/crypto";
import { rom as romConfig, type PlanCode, plans } from "@/config/koinonos.config";
import { appendAudit } from "@/modules/audit/application/append";
import { Rut } from "@/modules/identity/domain/schemas";
import { buildCamino, type RomInstrument } from "../domain/rom";
import { checkInDateAllowed, HabitCheckIn, summarizeHabits, type HabitDay } from "../domain/habits";
import { quotePlan, type D0Status, type PlanQuote } from "../domain/quote";
import { arcopDueDate, ArcopRequestInput, initialArcopStatus } from "../domain/arcop";
import { consentStatus } from "./consent-service";

export type UserCtx = RlsContext & { userId: string };

export class PortalError extends Error {
  constructor(readonly code: "NO_PATIENT" | "DATE_NOT_ALLOWED" | "ROM_NOT_OPEN" | "ALREADY_REGISTERED" | "AGE_MISMATCH") {
    super(code);
  }
}

/* -------------------------------------------------------------------------- */
/* Alta de ficha                                                               */
/* -------------------------------------------------------------------------- */

const Region = z.string().trim().max(60).optional();
export const RegisterPatientInput = z.object({
  fullName: z.string().trim().min(3).max(120),
  rut: Rut,
  birthDate: z.iso.date(),
  insurance: z.enum(["FONASA", "ISAPRE", "NONE", "OTHER"]),
  isapreName: z.string().trim().max(60).optional(),
  region: Region,
  commune: Region,
});
export const RegisterMinorInput = RegisterPatientInput.extend({
  relationship: z.enum(["MADRE", "PADRE", "TUTOR_LEGAL", "CUIDADOR_PERSONAL"]),
  guardianFullName: z.string().trim().min(3).max(120),
  guardianRut: Rut,
});

async function encryptIdentity(patientId: string, rut: string, fullName: string) {
  const c = fieldCipher();
  return {
    rutEnc: await c.encrypt(rut, `patients.rut_enc:${patientId}`),
    rutHash: lookupHash(rut, "rut"),
    nameEnc: await c.encrypt(fullName, `patients.full_name_enc:${patientId}`),
  };
}

export async function registerAdultPatient(ctx: UserCtx, raw: unknown): Promise<string> {
  const i = RegisterPatientInput.parse(raw);
  const id = randomUUID();
  const e = await encryptIdentity(id, i.rut, i.fullName);
  return withRlsContext(ctx, async (tx) => {
    try {
      await tx.$executeRaw`SELECT clinical_core.register_adult_patient(
        ${id}::uuid, ${e.rutEnc}, ${e.rutHash}, ${e.nameEnc}, ${i.birthDate}::date,
        ${i.insurance}::clinical_core."HealthInsurance", ${i.isapreName ?? null}, ${i.region ?? null}, ${i.commune ?? null})`;
    } catch (err) {
      const m = String((err as Error).message);
      if (m.includes("REGISTER_PATIENT_MINOR")) throw new PortalError("AGE_MISMATCH");
      if (m.includes("REGISTER_PATIENT_EXISTS") || m.includes("rut_hash")) throw new PortalError("ALREADY_REGISTERED");
      throw err;
    }
    await appendAudit(tx, { module: "CLINICAL", action: "PATIENT_REGISTERED", entityType: "patient", entityId: id });
    return id;
  });
}

export async function registerMinorPatient(ctx: UserCtx, raw: unknown): Promise<string> {
  const i = RegisterMinorInput.parse(raw);
  const id = randomUUID();
  const e = await encryptIdentity(id, i.rut, i.fullName);
  const c = fieldCipher();
  const repRutEnc = await c.encrypt(i.guardianRut, `legal_representatives.rut_enc:${id}`);
  const repNameEnc = await c.encrypt(i.guardianFullName, `legal_representatives.full_name_enc:${id}`);
  return withRlsContext(ctx, async (tx) => {
    try {
      await tx.$executeRaw`SELECT clinical_core.register_minor_patient(
        ${id}::uuid, ${e.rutEnc}, ${e.rutHash}, ${e.nameEnc}, ${i.birthDate}::date,
        ${i.insurance}::clinical_core."HealthInsurance", ${i.isapreName ?? null}, ${i.region ?? null}, ${i.commune ?? null},
        ${repRutEnc}, ${lookupHash(i.guardianRut, "rut")}, ${repNameEnc}, ${i.relationship})`;
    } catch (err) {
      const m = String((err as Error).message);
      if (m.includes("REGISTER_MINOR_ADULT")) throw new PortalError("AGE_MISMATCH");
      if (m.includes("rut_hash")) throw new PortalError("ALREADY_REGISTERED");
      throw err;
    }
    await appendAudit(tx, { module: "CLINICAL", action: "MINOR_PATIENT_REGISTERED", entityType: "patient", entityId: id });
    return id;
  });
}

/* -------------------------------------------------------------------------- */
/* Pacientes visibles para el usuario                                          */
/* -------------------------------------------------------------------------- */

export interface PatientSummary {
  id: string;
  fullName: string;
  birthDate: string;
  insurance: string;
  isSelf: boolean;
}

/** PATIENT: su propia ficha. GUARDIAN: los NNA que representa. */
export async function listMyPatients(ctx: UserCtx): Promise<PatientSummary[]> {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.patient.findMany({
      select: { id: true, userId: true, fullNameEnc: true, birthDate: true, insurance: true },
      orderBy: { createdAt: "asc" },
    }),
  );
  const c = fieldCipher();
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      fullName: await c.decryptString(r.fullNameEnc, `patients.full_name_enc:${r.id}`),
      birthDate: r.birthDate.toISOString().slice(0, 10),
      insurance: r.insurance,
      isSelf: r.userId === ctx.userId,
    })),
  );
}

/** Verifica (vía RLS) que el usuario puede operar sobre ese paciente. */
async function assertPatient(ctx: UserCtx, patientId: string): Promise<void> {
  const ok = await withRlsContext(ctx, (tx) => tx.patient.count({ where: { id: patientId } }));
  if (ok !== 1) throw new PortalError("NO_PATIENT");
}

/* -------------------------------------------------------------------------- */
/* Dos Caminos: cotización con D0                                              */
/* -------------------------------------------------------------------------- */

export async function d0Status(ctx: UserCtx, patientId: string): Promise<D0Status | null> {
  return withRlsContext(ctx, async (tx) => {
    const d0 = await tx.carePlan.findFirst({
      where: { patientId, planCode: "D0", status: { in: ["ACTIVE", "COMPLETED"] } },
      orderBy: { createdAt: "desc" },
      select: { startedAt: true, createdAt: true },
    });
    if (!d0) return null;
    const credited = await tx.carePlan.count({ where: { patientId, d0CreditClp: { gt: 0 }, status: { not: "CANCELLED" } } });
    return { date: d0.startedAt ?? d0.createdAt, alreadyCredited: credited > 0 };
  });
}

export async function quoteForPatient(ctx: UserCtx, patientId: string, codes: PlanCode[]): Promise<PlanQuote[]> {
  await assertPatient(ctx, patientId);
  const d0 = await d0Status(ctx, patientId);
  return codes.filter((c) => c in plans).map((c) => quotePlan(c, { d0 }));
}

/* -------------------------------------------------------------------------- */
/* Bitácora MEV                                                                */
/* -------------------------------------------------------------------------- */

export async function saveHabitCheckIn(ctx: UserCtx, patientId: string, raw: unknown): Promise<void> {
  const h = HabitCheckIn.parse(raw);
  if (!checkInDateAllowed(h.logDate)) throw new PortalError("DATE_NOT_ALLOWED");
  await assertPatient(ctx, patientId);
  const data = {
    sleepHours: h.sleepHours,
    morningSunlight: h.morningSunlight,
    screensCutoff: h.screensCutoff,
    vegetableServings: h.vegetableServings,
    legumeServings: h.legumeServings,
    movementMinutes: h.movementMinutes,
  };
  await withRlsContext(ctx, (tx) =>
    tx.habitLog.upsert({
      where: { patientId_logDate: { patientId, logDate: new Date(`${h.logDate}T00:00:00Z`) } },
      create: { patientId, logDate: new Date(`${h.logDate}T00:00:00Z`), ...data },
      update: data,
      select: { id: true },
    }),
  );
}

export async function recentHabits(ctx: UserCtx, patientId: string, days = 14): Promise<{ days: HabitDay[]; summary: ReturnType<typeof summarizeHabits> }> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await withRlsContext(ctx, (tx) =>
    tx.habitLog.findMany({ where: { patientId, logDate: { gte: since } }, orderBy: { logDate: "desc" } }),
  );
  const out: HabitDay[] = rows.map((r) => ({
    logDate: r.logDate.toISOString().slice(0, 10),
    sleepHours: r.sleepHours === null ? null : Number(r.sleepHours),
    morningSunlight: r.morningSunlight,
    screensCutoff: r.screensCutoff,
    vegetableServings: r.vegetableServings,
    legumeServings: r.legumeServings,
    movementMinutes: r.movementMinutes,
  }));
  return { days: out, summary: summarizeHabits(out) };
}

/* -------------------------------------------------------------------------- */
/* ROM: Mi Camino y respuesta de cuestionarios                                 */
/* -------------------------------------------------------------------------- */

export async function myCamino(ctx: UserCtx, patientId: string) {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.romAssessment.findMany({
      where: { patientId, status: "COMPLETED", instrument: { in: ["PHQ9", "GAD7", "BAT12"] } },
      select: { instrument: true, sessionNumber: true, totalScore: true },
    }),
  );
  return buildCamino(rows.map((r) => ({ ...r, instrument: r.instrument as RomInstrument })));
}

export async function pendingRom(ctx: UserCtx, patientId: string) {
  return withRlsContext(ctx, (tx) =>
    tx.romAssessment.findMany({
      where: { patientId, status: "SENT" },
      select: { id: true, instrument: true, sessionNumber: true, sentAt: true },
      orderBy: [{ sessionNumber: "asc" }, { instrument: "asc" }],
    }),
  );
}

export async function submitRom(ctx: UserCtx, assessmentId: string, items: number[]) {
  const e = romConfig.earlyWarning;
  return withRlsContext(ctx, async (tx) => {
    try {
      const rows = await tx.$queryRaw<{ total: number; alerts: string[] }[]>`
        SELECT * FROM clinical_core.rom_submit(${assessmentId}::uuid, ${items}::smallint[],
          ${e.worseningDeltaPoints}::int, ${e.evaluatedAtSession}::int, ${e.phq9Item9Threshold}::int)`;
      const r = rows[0]!;
      await appendAudit(tx, {
        module: "ROM",
        action: "ROM_COMPLETED",
        entityType: "rom_assessment",
        entityId: assessmentId,
        metadata: { alerts: r.alerts },
      });
      return r;
    } catch (err) {
      if (/ROM_NOT_OPEN|ROM_NOT_FOUND/.test(String((err as Error).message))) throw new PortalError("ROM_NOT_OPEN");
      throw err;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* ARCOP                                                                       */
/* -------------------------------------------------------------------------- */

export async function createArcopRequest(ctx: UserCtx, patientId: string, raw: unknown, ipHash: string) {
  const input = ArcopRequestInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const p = await tx.patient.findUnique({ where: { id: patientId }, select: { retentionUntil: true } });
    if (!p) throw new PortalError("NO_PATIENT");
    const now = new Date();
    const decision = initialArcopStatus(input, p.retentionUntil, now);
    const id = randomUUID();
    await tx.arcopRequest.create({
      data: {
        id,
        patientId,
        kind: input.kind,
        status: decision.status,
        detail: [input.kind === "CANCELLATION" ? `[alcance: ${input.scope}]` : null, input.detail].filter(Boolean).join(" ") || null,
        responseNote: decision.responseNote,
        dueAt: arcopDueDate(now),
      },
      select: { id: true },
    });
    await appendAudit(tx, {
      module: "SECURITY_ACCESS",
      action: "ARCOP_REQUESTED",
      entityType: "arcop_request",
      entityId: id,
      metadata: { kind: input.kind, status: decision.status },
      ipHash,
    });
    return { id, status: decision.status, responseNote: decision.responseNote };
  });
}

export async function listArcopRequests(ctx: UserCtx, patientId: string) {
  return withRlsContext(ctx, (tx) =>
    tx.arcopRequest.findMany({
      where: { patientId },
      orderBy: { createdAt: "desc" },
      select: { id: true, kind: true, status: true, detail: true, responseNote: true, dueAt: true, createdAt: true, exportSha256: true },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Panel del portal                                                            */
/* -------------------------------------------------------------------------- */

export async function portalOverview(ctx: UserCtx, patientId: string) {
  const [consent, camino, pending, habits, carePlans, retention] = await Promise.all([
    consentStatus(ctx, patientId),
    myCamino(ctx, patientId),
    pendingRom(ctx, patientId),
    recentHabits(ctx, patientId),
    withRlsContext(ctx, (tx) =>
      tx.carePlan.findMany({
        where: { patientId, status: { in: ["PENDING_PAYMENT", "ACTIVE"] } },
        select: { id: true, planCode: true, status: true, sessionsTotal: true, sessionsUsed: true, endsAt: true },
      }),
    ),
    withRlsContext(ctx, (tx) => tx.patient.findUnique({ where: { id: patientId }, select: { retentionUntil: true } })),
  ]);
  return { consent, camino, pendingRom: pending, habits, carePlans, retentionUntil: retention?.retentionUntil ?? null };
}
