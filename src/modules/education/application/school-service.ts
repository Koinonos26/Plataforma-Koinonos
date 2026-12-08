/**
 * Portal C · colegios MTSS. Cada operación corre con el contexto RLS de quien
 * llama: la coordinación del colegio ve y escribe solo su colegio; la
 * administración de Koinonos ve todos. El tamizaje se lee solo mediante
 * education.screening_report (k-anonimato n ≥ 5).
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { appendAudit } from "@/modules/audit/application/append";
import { education } from "@/config/koinonos.config";
import { alertLevel, cycleSummary, groupShares, ScreeningBatchInput, type ScreeningGroup, type SchoolCycle } from "../domain/screening";
import { nextStep, OpenProtocolInput, ProtocolNoteInput, ProtocolStepInput, stepStates, type ProtocolCode, type ProtocolStatus } from "../domain/protocols";
import { cicoSummary, CicoEnrollInput, CicoPointsInput, CicoStatusInput } from "../domain/cico";
import type { SepFolderContent } from "../domain/sep";

export type SchoolCtx = RlsContext & { userId: string };

export class SchoolError extends Error {
  constructor(readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID", message?: string) {
    super(message ?? code);
  }
}

const uuid = z.uuid();
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Traduce los errores de la base a errores del caso de uso. */
function mapDbError(e: unknown): never {
  const m = e instanceof Error ? e.message : String(e);
  if (/FORBIDDEN|42501|permission denied|NOT_FOUND/.test(m)) throw new SchoolError("FORBIDDEN");
  if (/PROTOCOL_STEP_ORDER/.test(m)) throw new SchoolError("CONFLICT", "Primero registra el paso anterior.");
  if (/PROTOCOL_STEP_DONE/.test(m)) throw new SchoolError("CONFLICT", "Ese paso ya está registrado.");
  if (/PROTOCOL_CLOSED/.test(m)) throw new SchoolError("CONFLICT", "El caso está cerrado.");
  if (/CICO_NOT_ACTIVE/.test(m)) throw new SchoolError("CONFLICT", "El estudiante ya no está en CICO.");
  if (/CICO_DAY_OUT_OF_RANGE|cico_points_weekday/.test(m)) throw new SchoolError("INVALID", "La fecha debe ser un día hábil entre el inicio de CICO y hoy.");
  if (/cico_one_active|Unique constraint/.test(m)) throw new SchoolError("CONFLICT", "Ese estudiante ya tiene un registro activo.");
  if (/SEP_FUTURE_MONTH/.test(m)) throw new SchoolError("INVALID", "No se puede generar la carpeta de un mes futuro.");
  throw e;
}

async function assertSchool(tx: Parameters<Parameters<typeof withRlsContext>[1]>[0], schoolId: string) {
  // RLS schools_scoped: la coordinación solo ve su colegio.
  const s = await tx.school.findUnique({ where: { id: schoolId }, select: { id: true } });
  if (!s) throw new SchoolError("NOT_FOUND");
}

/* ------------------------------------------------------------------ colegios */

export async function mySchools(ctx: SchoolCtx) {
  return withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ id: string; name: string; rbd: string; segment: "SMALL" | "STANDARD"; student_count: number; sep_funded: boolean }[]>`
      SELECT * FROM education.my_schools()`,
  );
}

/* ------------------------------------------------------------------ tamizaje */

interface ReportRow {
  group_label: string; cycle: SchoolCycle; merged_courses: number; respondents: number; complete_mental_health: number;
  vulnerable: number; symptomatic_but_content: number; troubled: number; internalizing_flags: number;
}

export async function screeningCuts(ctx: SchoolCtx, schoolId: string) {
  const id = uuid.parse(schoolId);
  return withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ year: number; cut: number; courses: number }[]>`SELECT * FROM education.screening_cuts(${id}::uuid)`,
  ).catch(mapDbError);
}

export async function screeningReport(ctx: SchoolCtx, schoolId: string, year: number, cut: number) {
  const id = uuid.parse(schoolId);
  const rows = await withRlsContext(ctx, (tx) =>
    tx.$queryRaw<ReportRow[]>`SELECT * FROM education.screening_report(${id}::uuid, ${year}::int, ${cut}::int, ${education.reportMinGroupSize}::int)`,
  ).catch(mapDbError);
  const groups: ScreeningGroup[] = rows.map((r) => ({
    groupLabel: r.group_label, cycle: r.cycle, mergedCourses: r.merged_courses, respondents: r.respondents,
    completeMentalHealth: r.complete_mental_health, vulnerable: r.vulnerable, symptomaticButContent: r.symptomatic_but_content,
    troubled: r.troubled, internalizingFlags: r.internalizing_flags,
  }));
  return {
    year, cut,
    groups: groups.map((g) => ({ ...g, ...groupShares(g), alert: alertLevel(g) })),
    cycles: cycleSummary(groups),
  };
}

/** Registro del tamizaje por el equipo Koinonos (ADMIN): reemplaza los cursos del corte. */
export async function recordScreening(ctx: SchoolCtx, schoolId: string, raw: unknown) {
  const id = uuid.parse(schoolId);
  const input = ScreeningBatchInput.parse(raw);
  const labels = new Set(input.courses.map((c) => c.courseLabel.toLowerCase()));
  if (labels.size !== input.courses.length) throw new SchoolError("INVALID", "Hay cursos repetidos en la carga.");
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, id);
    for (const c of input.courses) {
      const data = {
        cycle: c.cycle, respondents: c.respondents, completeMentalHealth: c.completeMentalHealth, vulnerable: c.vulnerable,
        symptomaticButContent: c.symptomaticButContent, troubled: c.troubled, internalizingFlags: c.internalizingFlags, enteredBy: ctx.userId,
      };
      await tx.screeningAggregate.upsert({
        where: { schoolId_year_cut_courseLabel: { schoolId: id, year: input.year, cut: input.cut, courseLabel: c.courseLabel } },
        create: { schoolId: id, year: input.year, cut: input.cut, courseLabel: c.courseLabel, ...data },
        update: data,
      });
    }
    return { courses: input.courses.length };
  }).catch(mapDbError);
}

/* ---------------------------------------------------------------- protocolos */

export async function listProtocolCases(ctx: SchoolCtx, schoolId: string, opts: { includeClosed?: boolean } = {}) {
  const id = uuid.parse(schoolId);
  const now = new Date();
  const cases = await withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, id);
    return tx.protocolCase.findMany({
      where: { schoolId: id, ...(opts.includeClosed ? {} : { status: { not: "CLOSED" } }) },
      orderBy: [{ status: "desc" }, { openedAt: "desc" }],
      take: 200,
    });
  });
  return cases.map((c) => ({
    id: c.id, protocol: c.protocol as ProtocolCode, status: c.status as ProtocolStatus, studentRef: c.studentRef,
    courseLabel: c.courseLabel, openedAt: c.openedAt, closedAt: c.closedAt,
    steps: stepStates(c, now), next: nextStep(c),
  }));
}

export async function getProtocolCase(ctx: SchoolCtx, schoolId: string, caseId: string) {
  const [sid, cid] = [uuid.parse(schoolId), uuid.parse(caseId)];
  const c = await withRlsContext(ctx, (tx) =>
    tx.protocolCase.findFirst({
      where: { id: cid, schoolId: sid },
      include: { actions: { orderBy: { createdAt: "asc" } }, referrals: { select: { referralCode: true, status: true, issuedAt: true, redeemedAt: true } } },
    }),
  );
  if (!c) throw new SchoolError("NOT_FOUND");
  return {
    id: c.id, protocol: c.protocol as ProtocolCode, status: c.status as ProtocolStatus, studentRef: c.studentRef,
    courseLabel: c.courseLabel, summary: c.summary, openedAt: c.openedAt, closedAt: c.closedAt,
    dues: [c.due24hAt, c.due48hAt, c.due10dAt] as const,
    done: [c.step24hDoneAt, c.step48hDoneAt, c.step10dDoneAt] as const,
    steps: stepStates(c), next: nextStep(c),
    actions: c.actions.map((a) => ({ id: a.id, step: a.step, note: a.note, createdAt: a.createdAt, mine: a.createdBy === ctx.userId })),
    referrals: c.referrals,
  };
}

export async function openProtocolCase(ctx: SchoolCtx, schoolId: string, raw: unknown) {
  const id = uuid.parse(schoolId);
  const input = OpenProtocolInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, id);
    // Los plazos y la apertura los fija el trigger protocol_case_guard.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO education.protocol_cases (school_id, protocol, student_ref, course_label, summary, due_24h_at, due_48h_at, due_10d_at)
      VALUES (${id}::uuid, ${input.protocol}::education."SchoolProtocol", ${input.studentRef}, ${input.courseLabel ?? null},
              ${input.summary}, now(), now(), now())
      RETURNING id`;
    return { id: rows[0]!.id };
  }).catch(mapDbError);
}

export async function completeProtocolStep(ctx: SchoolCtx, schoolId: string, caseId: string, raw: unknown) {
  const [sid, cid] = [uuid.parse(schoolId), uuid.parse(caseId)];
  const input = ProtocolStepInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const c = await tx.protocolCase.findFirst({ where: { id: cid, schoolId: sid }, select: { id: true } });
    if (!c) throw new SchoolError("NOT_FOUND");
    const r = await tx.$queryRaw<{ status: string }[]>`
      SELECT education.complete_protocol_step(${cid}::uuid, ${input.step}::int, ${input.note})::text AS status`;
    return { status: r[0]!.status as ProtocolStatus };
  }).catch(mapDbError);
}

export async function addProtocolNote(ctx: SchoolCtx, schoolId: string, caseId: string, raw: unknown) {
  const [sid, cid] = [uuid.parse(schoolId), uuid.parse(caseId)];
  const input = ProtocolNoteInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const c = await tx.protocolCase.findFirst({ where: { id: cid, schoolId: sid }, select: { status: true } });
    if (!c) throw new SchoolError("NOT_FOUND");
    if (c.status === "CLOSED") throw new SchoolError("CONFLICT", "El caso está cerrado.");
    await tx.protocolAction.create({ data: { caseId: cid, note: input.note, createdBy: ctx.userId } });
    await appendAudit(tx, { module: "EDUCATION", action: "PROTOCOL_NOTE", entityType: "protocol_cases", entityId: cid });
    return { ok: true };
  }).catch(mapDbError);
}

/* ---------------------------------------------------------------- Fast-Track */

export async function issueReferral(ctx: SchoolCtx, schoolId: string, caseId?: string) {
  const sid = uuid.parse(schoolId);
  const cid = caseId ? uuid.parse(caseId) : null;
  return withRlsContext(ctx, async (tx) => {
    const r = await tx.$queryRaw<{ code: string }[]>`SELECT education.issue_school_referral(${sid}::uuid, ${cid}::uuid) AS code`;
    return { code: r[0]!.code, validDays: education.fastTrackCodeDays };
  }).catch(mapDbError);
}

export async function listReferrals(ctx: SchoolCtx, schoolId: string) {
  const sid = uuid.parse(schoolId);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    return tx.schoolReferral.findMany({
      where: { schoolId: sid }, orderBy: { issuedAt: "desc" }, take: 100,
      select: { id: true, referralCode: true, status: true, issuedAt: true, redeemedAt: true, expiresAt: true, protocolCaseId: true },
    });
  });
}

/* ---------------------------------------------------------------------- CICO */

export async function listCico(ctx: SchoolCtx, schoolId: string) {
  const sid = uuid.parse(schoolId);
  const students = await withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    return tx.cicoStudent.findMany({
      where: { schoolId: sid, OR: [{ status: "ACTIVE" }, { closedOn: { gte: new Date(Date.now() - 90 * 86_400_000) } }] },
      include: { points: { orderBy: { day: "asc" } } },
      orderBy: [{ status: "asc" }, { courseLabel: "asc" }, { studentRef: "asc" }],
    });
  });
  return students.map((s) => ({
    id: s.id, studentRef: s.studentRef, courseLabel: s.courseLabel, mentorLabel: s.mentorLabel, goalPct: s.goalPct,
    startedOn: dayKey(s.startedOn), status: s.status, closedOn: s.closedOn ? dayKey(s.closedOn) : null,
    summary: cicoSummary(s.points.map((p) => ({ day: dayKey(p.day), pointsEarned: p.pointsEarned, pointsPossible: p.pointsPossible, checkedIn: p.checkedIn, checkedOut: p.checkedOut })), s.goalPct),
  }));
}

export async function enrollCico(ctx: SchoolCtx, schoolId: string, raw: unknown) {
  const sid = uuid.parse(schoolId);
  const input = CicoEnrollInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    const s = await tx.cicoStudent.create({ data: { schoolId: sid, ...input, createdBy: ctx.userId }, select: { id: true } });
    await appendAudit(tx, { module: "EDUCATION", action: "CICO_ENROLLED", entityType: "cico_students", entityId: s.id });
    return s;
  }).catch(mapDbError);
}

export async function recordCicoPoints(ctx: SchoolCtx, schoolId: string, studentId: string, raw: unknown) {
  const [sid, cid] = [uuid.parse(schoolId), uuid.parse(studentId)];
  const input = CicoPointsInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const s = await tx.cicoStudent.findFirst({ where: { id: cid, schoolId: sid }, select: { id: true } });
    if (!s) throw new SchoolError("NOT_FOUND");
    const day = new Date(`${input.day}T00:00:00Z`);
    const data = { pointsEarned: input.pointsEarned, pointsPossible: input.pointsPossible, checkedIn: input.checkedIn, checkedOut: input.checkedOut, recordedBy: ctx.userId, recordedAt: new Date() };
    await tx.cicoPoint.upsert({ where: { cicoStudentId_day: { cicoStudentId: cid, day } }, create: { cicoStudentId: cid, day, ...data }, update: data });
    return { ok: true };
  }).catch(mapDbError);
}

export async function changeCicoStatus(ctx: SchoolCtx, schoolId: string, studentId: string, raw: unknown) {
  const [sid, cid] = [uuid.parse(schoolId), uuid.parse(studentId)];
  const { status } = CicoStatusInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const r = await tx.cicoStudent.updateMany({
      where: { id: cid, schoolId: sid, status: "ACTIVE" },
      data: { status, closedOn: new Date(`${new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" })}T00:00:00Z`) },
    });
    if (r.count !== 1) throw new SchoolError("NOT_FOUND");
    await appendAudit(tx, { module: "EDUCATION", action: `CICO_${status}`, entityType: "cico_students", entityId: cid });
    return { status };
  }).catch(mapDbError);
}

/* ------------------------------------------------------------ capacitaciones */

export const TrainingInput = z.object({
  title: z.string().trim().min(3).max(200),
  heldOn: z.iso.date(),
  attendees: z.number().int().min(1).max(5000),
  facilitator: z.string().trim().max(120).optional(),
  actaReference: z.string().trim().max(200).optional(),
});

export async function listTrainings(ctx: SchoolCtx, schoolId: string) {
  const sid = uuid.parse(schoolId);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    return tx.trainingRecord.findMany({ where: { schoolId: sid }, orderBy: { heldAt: "desc" }, take: 100 });
  });
}

export async function recordTraining(ctx: SchoolCtx, schoolId: string, raw: unknown) {
  const sid = uuid.parse(schoolId);
  const input = TrainingInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    // Mediodía en Chile para que la fecha no cambie con la zona horaria.
    const heldAt = new Date(`${input.heldOn}T16:00:00Z`);
    const t = await tx.trainingRecord.create({
      data: { schoolId: sid, title: input.title, heldAt, attendees: input.attendees, facilitator: input.facilitator ?? null,
              actaFileKey: input.actaReference ?? null, createdBy: ctx.userId },
      select: { id: true },
    });
    return t;
  }).catch(mapDbError);
}

/* ---------------------------------------------------------------- carpeta SEP */

export async function listSepFolders(ctx: SchoolCtx, schoolId: string) {
  const sid = uuid.parse(schoolId);
  return withRlsContext(ctx, async (tx) => {
    await assertSchool(tx, sid);
    return tx.sepMonthlyFolder.findMany({ where: { schoolId: sid }, orderBy: { month: "desc" }, select: { id: true, month: true, sha256: true, generatedAt: true } });
  });
}

const MonthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export async function generateSepFolder(ctx: SchoolCtx, schoolId: string, month: string) {
  const sid = uuid.parse(schoolId);
  const m = MonthInput.parse(month);
  return withRlsContext(ctx, async (tx) => {
    const r = await tx.$queryRaw<{ folder_id: string; sha256: string }[]>`
      SELECT folder_id, sha256 FROM education.generate_sep_folder(${sid}::uuid, ${`${m}-01`}::date)`;
    return { id: r[0]!.folder_id, sha256: r[0]!.sha256 };
  }).catch(mapDbError);
}

export async function getSepFolder(ctx: SchoolCtx, schoolId: string, month: string) {
  const sid = uuid.parse(schoolId);
  const m = MonthInput.parse(month);
  const f = await withRlsContext(ctx, (tx) =>
    tx.sepMonthlyFolder.findUnique({ where: { schoolId_month: { schoolId: sid, month: new Date(`${m}-01T00:00:00Z`) } } }),
  );
  if (!f || !f.content || !f.sha256) throw new SchoolError("NOT_FOUND");
  return { id: f.id, month: m, sha256: f.sha256, generatedAt: f.generatedAt, content: f.content as unknown as SepFolderContent };
}

/* ------------------------------------------------------------------ tablero */

export async function schoolOverview(ctx: SchoolCtx, schoolId: string) {
  const sid = uuid.parse(schoolId);
  const [schools, cases, cico, referrals, cuts] = await Promise.all([
    mySchools(ctx), listProtocolCases(ctx, sid), listCico(ctx, sid), listReferrals(ctx, sid), screeningCuts(ctx, sid),
  ]);
  const school = schools.find((s) => s.id === sid);
  if (!school) throw new SchoolError("NOT_FOUND");
  const latest = cuts[0] ? await screeningReport(ctx, sid, cuts[0].year, cuts[0].cut) : null;
  return { school, cases, cico, referrals, latestScreening: latest };
}
