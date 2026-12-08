/**
 * Ola 1 · casos de uso. Cada programa respeta su feature flag:
 *   ola1.craft_families · ola1.return_to_work_oms · ola1.crisis_grief ·
 *   ola1.institutional_unach_cala
 * Las reglas de negocio (orden de hitos, SLA, precios, cupos) las aplica la
 * base de datos; aquí se validan entradas y se traducen errores.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { flag } from "@/lib/flags";
import type { FeatureFlagKey } from "@/config/koinonos.config";
import { ola1 } from "@/config/koinonos.config";
import { listCarePatients } from "@/modules/clinical/application/chart-service";
import {
  ContractInput, CraftEnrollInput, CraftEnrollmentUpdate, CraftJoinInput, CraftS6LinkInput, CraftSessionInput, CreateCraftGroupInput, CreateRtwInput,
  CrisisAdvanceInput, CrisisRequestInput, RetainerInput, RtwMilestoneInput, type CraftPriceCode, type RtwKind,
} from "../domain/programs";

export type ProgramCtx = RlsContext & { userId: string };

export class ProgramError extends Error {
  constructor(readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID" | "DISABLED", message?: string) {
    super(message ?? code);
  }
}

const messages: [RegExp, ProgramError["code"], string][] = [
  [/CRAFT_GROUP_FULL/, "CONFLICT", "El grupo no tiene cupos disponibles."],
  [/CRAFT_GROUP_CLOSED/, "CONFLICT", "El grupo está cerrado."],
  [/CRAFT_SESSION_RANGE/, "INVALID", "El número de sesión está fuera del plan del grupo."],
  [/CRAFT_ENROLLMENT_INVALID/, "INVALID", "Hay participantes que no pertenecen a este grupo."],
  [/CRAFT_ENGAGED_DATE/, "INVALID", "La fecha de ingreso a tratamiento debe estar entre la inscripción y hoy."],
  [/CRAFT_S6_LINK_INVALID/, "INVALID", "El vínculo preferente requiere otro paciente con Plan S6 Libertad activo."],
  [/CRAFT_PRICE_LOCKED/, "CONFLICT", "Ya hay cuotas pagadas: la tarifa de esta inscripción no puede cambiar."],
  [/CRISIS_CUSTOM_REASON/, "INVALID", "El despliegue a medida requiere su motivo (varias semanas o traslado con viáticos)."],
  [/CONSENT_REQUIRED/, "CONFLICT", "La persona debe firmar el consentimiento informado antes de participar."],
  [/craft_enrollments_group_id_patient_id_key|Unique constraint/, "CONFLICT", "La persona ya está inscrita en este grupo."],
  [/RTW_READINESS_FIRST/, "CONFLICT", "Primero registra la evaluación de preparación."],
  [/RTW_EMPLOYER_CONSENT_REQUIRED/, "CONFLICT", "Las sesiones tripartitas requieren el consentimiento de la persona para informar a su empleador."],
  [/RTW_FOLLOWUP_EARLY/, "CONFLICT", "Los seguimientos se registran después de completar la intervención."],
  [/RTW_MILESTONE_DONE/, "CONFLICT", "Ese hito ya está registrado."],
  [/RTW_CASE_CLOSED/, "CONFLICT", "El caso está cerrado."],
  [/RTW_APPOINTMENT_INVALID|RTW_APPOINTMENT_KIND/, "INVALID", "La cita no corresponde a este hito o a esta persona."],
  [/rtw_one_open_case/, "CONFLICT", "La persona ya tiene un caso de Retorno al Trabajo abierto."],
  [/rtw_consent_needs_employer/, "INVALID", "Para informar al empleador, primero indica cuál es."],
  [/CRISIS_RETAINER_OVERLAP/, "CONFLICT", "La organización ya tiene un retainer en esas fechas."],
  [/CRISIS_NOT_RESPONDED/, "CONFLICT", "Registra primero el contacto inicial."],
  [/CRISIS_ALREADY_RESPONDED|CRISIS_CLOSED|CRISIS_FOLLOWUP_DONE|CRISIS_NOT_CLOSED|CRISIS_KIND_UNCHANGED/, "CONFLICT", "La activación ya está en otro estado."],
  [/crisis_no_rut/, "INVALID", "No incluyas RUT en la descripción."],
  [/combo_parts/, "INVALID", "El Combo requiere casos de Retorno al Trabajo y un retainer de crisis."],
  [/FORBIDDEN|42501|permission denied|row-level security/, "FORBIDDEN", "No tienes permiso para esta acción."],
];

function mapDbError(e: unknown): never {
  const m = e instanceof Error ? e.message : String(e);
  for (const [re, code, msg] of messages) if (re.test(m)) throw new ProgramError(code, msg);
  throw e;
}

export async function requireFlag(key: FeatureFlagKey): Promise<void> {
  if (!(await flag(key))) throw new ProgramError("DISABLED", "Este programa aún no está habilitado.");
}

export async function enabledPrograms() {
  const [craft, rtw, crisis, inst] = await Promise.all([
    flag("ola1.craft_families"), flag("ola1.return_to_work_oms"), flag("ola1.crisis_grief"), flag("ola1.institutional_unach_cala"),
  ]);
  return { craft, rtw, crisis, inst };
}

const dayKey = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const uuid = z.uuid();

/* ================================================================= CRAFT */

export async function listCraftGroups(ctx: ProgramCtx) {
  return withRlsContext(ctx, (tx) =>
    tx.craftGroup.findMany({
      orderBy: { startsOn: "desc" },
      select: { id: true, title: true, startsOn: true, sessionsPlanned: true, capacity: true, modality: true, status: true, facilitatorId: true,
        _count: { select: { enrollments: { where: { status: "ACTIVE" } } } } },
    }),
  );
}

export async function createCraftGroup(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.craft_families");
  const v = CreateCraftGroupInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const pr = await tx.practitioner.findUnique({ where: { userId: ctx.userId }, select: { id: true } });
    if (!pr) throw new ProgramError("FORBIDDEN", "Tu cuenta no tiene ficha profesional activa.");
    return tx.craftGroup.create({
      data: { title: v.title, facilitatorId: pr.id, startsOn: new Date(v.startsOn), sessionsPlanned: v.sessionsPlanned, capacity: v.capacity, modality: v.modality },
      select: { id: true },
    });
  }).catch(mapDbError);
}

export async function craftGroupDetail(ctx: ProgramCtx, groupId: string) {
  const id = uuid.parse(groupId);
  const g = await withRlsContext(ctx, async (tx) => {
    const group = await tx.craftGroup.findUnique({ where: { id }, select: { id: true, title: true, startsOn: true, sessionsPlanned: true, sessionMinutes: true, capacity: true, modality: true, status: true } });
    if (!group) throw new ProgramError("NOT_FOUND");
    // RLS: solo el facilitador o la dirección médica ven participantes.
    const enrollments = await tx.craftEnrollment.findMany({
      where: { groupId: id }, orderBy: { enrolledAt: "asc" },
      select: { id: true, patientId: true, relation: true, referralSource: true, status: true, lovedOneEngagedOn: true,
        priceCode: true, carePlanId: true, s6PatientId: true,
        attendance: { select: { sessionNo: true, present: true } } },
    });
    const [summary] = await tx.$queryRaw<{ enrolled: number; active: number; sessions_held: number; attendance_pct: string | null; engaged: number; engagement_pct: string | null }[]>`
      SELECT * FROM clinical_core.craft_group_summary(${id}::uuid)`;
    // Cuotas pagadas por inscripción (RLS de pagos: el equipo tratante).
    const paid = await tx.$queryRaw<{ enrollment_id: string; paid_installments: number; paid_clp: number }[]>`
      SELECT * FROM clinical_core.craft_payment_status(${id}::uuid)`;
    const s6Candidates = await tx.$queryRaw<{ patient_id: string }[]>`
      SELECT DISTINCT cp.patient_id FROM clinical_core.care_plans cp WHERE cp.plan_code = 'S6' AND cp.status = 'ACTIVE'`;
    return { group, enrollments, summary: summary ?? null, paid: new Map(paid.map((p) => [p.enrollment_id, p])), s6: s6Candidates.map((x) => x.patient_id) };
  }).catch(mapDbError);
  const care = await listCarePatients(ctx).catch(() => []);
  const names = new Map(care.map((p) => [p.id, p.fullName]));
  const s6 = new Set(g.s6);
  return {
    group: g.group, summary: g.summary,
    enrollments: g.enrollments.map((e) => {
      const price = e.priceCode ? ola1.craft.prices[e.priceCode as CraftPriceCode] : null;
      const p = g.paid.get(e.id);
      return {
        id: e.id, patientId: e.patientId, relation: e.relation, referralSource: e.referralSource, status: e.status,
        attendance: e.attendance, name: names.get(e.patientId) ?? "Participante", engagedOn: dayKey(e.lovedOneEngagedOn),
        priceCode: e.priceCode as CraftPriceCode | null, priceTotal: price?.totalClp ?? null, installments: price?.installments ?? null,
        paidInstallments: p?.paid_installments ?? 0, paidClp: p?.paid_clp ?? 0, hasS6Link: e.s6PatientId !== null,
      };
    }),
    carePatients: care.map((p) => ({ id: p.id, name: p.fullName })),
    s6Patients: care.filter((p) => s6.has(p.id)).map((p) => ({ id: p.id, name: p.fullName })),
  };
}

export async function recordCraftSession(ctx: ProgramCtx, groupId: string, input: unknown) {
  await requireFlag("ola1.craft_families");
  const id = uuid.parse(groupId);
  const v = CraftSessionInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT clinical_core.craft_record_session(${id}::uuid, ${v.session}::int, ${v.present}::uuid[]) AS n`;
    return { recorded: r?.n ?? 0 };
  }).catch(mapDbError);
}

export async function updateCraftEnrollment(ctx: ProgramCtx, enrollmentId: string, input: unknown) {
  await requireFlag("ola1.craft_families");
  const id = uuid.parse(enrollmentId);
  const v = CraftEnrollmentUpdate.parse(input);
  return withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`SELECT clinical_core.craft_update_enrollment(${id}::uuid, ${v.status}, ${v.engagedOn}::date)`;
    return { ok: true };
  }).catch(mapDbError);
}

export async function enrollCraft(ctx: ProgramCtx, groupId: string, input: unknown) {
  await requireFlag("ola1.craft_families");
  const id = uuid.parse(groupId);
  const v = CraftEnrollInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT clinical_core.craft_enroll(${id}::uuid, ${v.patientId}::uuid, ${v.relation}, 'DIRECTO', ${v.s6PatientId}::uuid) AS id`;
    const e = await tx.craftEnrollment.findUnique({ where: { id: r!.id }, select: { priceCode: true } });
    return { enrollmentId: r!.id, priceCode: e?.priceCode ?? null };
  }).catch(mapDbError);
}

export async function linkCraftS6(ctx: ProgramCtx, enrollmentId: string, input: unknown) {
  await requireFlag("ola1.craft_families");
  const id = uuid.parse(enrollmentId);
  const v = CraftS6LinkInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ code: string }[]>`SELECT clinical_core.craft_link_s6(${id}::uuid, ${v.s6PatientId}::uuid) AS code`;
    return { priceCode: r!.code };
  }).catch(mapDbError);
}

export async function openCraftGroups(ctx: ProgramCtx) {
  return withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ id: string; title: string; starts_on: Date; sessions_planned: number; session_minutes: number; modality: "ONLINE" | "PRESENCIAL" | "HIBRIDA"; seats_left: number }[]>`
      SELECT * FROM clinical_core.craft_open_groups()`,
  );
}

export async function joinCraftGroup(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.craft_families");
  const v = CraftJoinInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT clinical_core.craft_join(${v.groupId}::uuid, ${v.patientId}::uuid, ${v.relation}) AS id`;
    return { enrollmentId: r!.id };
  }).catch(mapDbError);
}

/* ==================================================== Retorno al Trabajo */

export async function listRtwCases(ctx: ProgramCtx) {
  const rows = await withRlsContext(ctx, (tx) =>
    tx.rtwCase.findMany({
      orderBy: { startedOn: "desc" },
      select: { id: true, patientId: true, employerOrgId: true, startedOn: true, endsOn: true, status: true, employerShareConsent: true,
        milestones: { select: { kind: true, seq: true, dueOn: true, doneOn: true } } },
    }),
  );
  const names = new Map((await listCarePatients(ctx).catch(() => [])).map((p) => [p.id, p.fullName]));
  return rows.map((r) => ({
    ...r, name: names.get(r.patientId) ?? "Paciente", startedOn: dayKey(r.startedOn)!, endsOn: dayKey(r.endsOn)!,
    milestones: r.milestones.map((m) => ({ kind: m.kind as RtwKind, seq: m.seq, dueOn: dayKey(m.dueOn)!, doneOn: dayKey(m.doneOn) })),
  }));
}

export async function createRtwCase(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.return_to_work_oms");
  const v = CreateRtwInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const pr = await tx.practitioner.findUnique({ where: { userId: ctx.userId }, select: { id: true } });
    if (!pr) throw new ProgramError("FORBIDDEN", "Tu cuenta no tiene ficha profesional activa.");
    return tx.rtwCase.create({
      data: { patientId: v.patientId, employerOrgId: v.employerOrgId, leadPractitionerId: pr.id, startedOn: new Date(v.startedOn),
        priceClp: ola1.returnToWorkOms.priceClpPerCase },
      select: { id: true },
    });
  }).catch(mapDbError);
}

export async function completeRtwMilestone(ctx: ProgramCtx, caseId: string, input: unknown) {
  await requireFlag("ola1.return_to_work_oms");
  const id = uuid.parse(caseId);
  const v = RtwMilestoneInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ s: string }[]>`
      SELECT clinical_core.rtw_complete_milestone(${id}::uuid, ${v.kind}, ${v.seq}::int, ${v.appointmentId}::uuid) AS s`;
    return { status: r!.s };
  }).catch(mapDbError);
}

export async function setRtwConsent(ctx: ProgramCtx, caseId: string, input: unknown) {
  await requireFlag("ola1.return_to_work_oms");
  const id = uuid.parse(caseId);
  const v = z.object({ consent: z.boolean(), employerOrgId: z.uuid().nullable().optional() }).parse(input);
  return withRlsContext(ctx, async (tx) => {
    await tx.rtwCase.update({ where: { id }, data: { employerShareConsent: v.consent, ...(v.employerOrgId !== undefined ? { employerOrgId: v.employerOrgId } : {}) } });
    return { ok: true };
  }).catch(mapDbError);
}

export async function cancelRtwCase(ctx: ProgramCtx, caseId: string, input: unknown) {
  const id = uuid.parse(caseId);
  const v = z.object({ reason: z.string().trim().min(3).max(300) }).parse(input);
  return withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`SELECT clinical_core.rtw_cancel(${id}::uuid, ${v.reason})`;
    return { ok: true };
  }).catch(mapDbError);
}

export async function rtwEmployerView(ctx: ProgramCtx, orgId: string) {
  const id = uuid.parse(orgId);
  return withRlsContext(ctx, (tx) =>
    tx.$queryRaw<{ case_ref: string; started_on: Date; ends_on: Date; status: string; core_done: number; core_total: number;
      next_tripartite: Date | null; followup_30_done: boolean; followup_60_done: boolean }[]>`
      SELECT * FROM clinical_core.rtw_employer_view(${id}::uuid)`,
  ).catch(mapDbError);
}

/** Organizaciones que pueden ser empleadoras en un caso RTW. */
export async function employerOptions(ctx: ProgramCtx) {
  return withRlsContext(ctx, (tx) =>
    tx.organization.findMany({ where: { isActive: true, kind: { in: ["CONVENIO_UNION_CHILENA", "CHURCH_FIELD", "COMPANY", "UNIVERSITY", "CLINIC", "SCHOOL"] } },
      select: { id: true, name: true }, orderBy: { name: "asc" } }),
  );
}

/* ======================================================== Crisis y Duelo */

export async function listCrisis(ctx: ProgramCtx, organizationId?: string) {
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.crisisActivation.findMany({
      where: organizationId ? { organizationId } : {},
      orderBy: { requestedAt: "desc" }, take: 200,
      select: { id: true, organizationId: true, kind: true, eventType: true, sites: true, summary: true, requestedAt: true, slaDueAt: true,
        firstResponseAt: true, closedAt: true, followupDueOn: true, followupDoneOn: true, billableUf: true, billingNote: true,
        pricingStatus: true, customReason: true },
    });
    const orgs = await tx.organization.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.organizationId))] } }, select: { id: true, name: true } });
    const name = new Map(orgs.map((o) => [o.id, o.name]));
    return rows.map((r) => ({ ...r, orgName: name.get(r.organizationId) ?? "—", billableUf: r.billableUf === null ? null : Number(r.billableUf),
      followupDueOn: dayKey(r.followupDueOn), followupDoneOn: dayKey(r.followupDoneOn) }));
  });
}

export async function requestCrisis(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.crisis_grief");
  const v = CrisisRequestInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ activation_id: string; sla_due_at: Date; kind: string; billable_uf: string | null; pricing_status: string; billing_note: string }[]>`
      SELECT * FROM clinical_core.request_crisis_activation(${v.organizationId}::uuid, ${v.kind}, ${v.eventType}, ${v.sites}::text[], ${v.summary}, ${v.customReason})`;
    return {
      id: r!.activation_id, slaDueAt: r!.sla_due_at, kind: r!.kind, billableUf: r!.billable_uf === null ? null : Number(r!.billable_uf),
      pricingStatus: r!.pricing_status, billingNote: r!.billing_note,
    };
  }).catch(mapDbError);
}

export async function advanceCrisis(ctx: ProgramCtx, activationId: string, input: unknown) {
  await requireFlag("ola1.crisis_grief");
  const id = uuid.parse(activationId);
  const v = CrisisAdvanceInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`SELECT clinical_core.crisis_advance(${id}::uuid, ${v.action}, ${v.kind ?? null}, ${v.customReason})`;
    return { ok: true };
  }).catch(mapDbError);
}

export async function listRetainers(ctx: ProgramCtx) {
  return withRlsContext(ctx, (tx) =>
    tx.crisisRetainer.findMany({ orderBy: { validFrom: "desc" },
      select: { id: true, organizationId: true, validFrom: true, validUntil: true, feeUf: true, includedInterventions: true,
        _count: { select: { activations: { where: { kind: "BRIEF_CONTAINMENT" } } } } } }),
  ).then((rows) => rows.map((r) => ({ ...r, feeUf: Number(r.feeUf), validFrom: dayKey(r.validFrom)!, validUntil: dayKey(r.validUntil)!, briefUsed: r._count.activations })));
}

export async function createRetainer(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.crisis_grief");
  const v = RetainerInput.parse(input);
  return withRlsContext(ctx, (tx) =>
    tx.crisisRetainer.create({
      data: { organizationId: v.organizationId, validFrom: new Date(v.validFrom), validUntil: new Date(v.validUntil),
        feeUf: ola1.crisisGrief.retainerUfPerYear, includedInterventions: ola1.crisisGrief.retainerIncludedInterventions },
      select: { id: true },
    }),
  ).catch(mapDbError);
}

/* ============================================ Contratos institucionales */

export async function listContracts(ctx: ProgramCtx) {
  return withRlsContext(ctx, (tx) => tx.institutionalContract.findMany({ orderBy: { validFrom: "desc" } }))
    .then((rows) => rows.map((r) => ({ ...r, validFrom: dayKey(r.validFrom)!, validUntil: dayKey(r.validUntil)! })));
}

export async function createContract(ctx: ProgramCtx, input: unknown) {
  await requireFlag("ola1.institutional_unach_cala");
  const v = ContractInput.parse(input);
  const c = ola1.institutionalContracts;
  return withRlsContext(ctx, (tx) =>
    tx.institutionalContract.create({
      data: {
        organizationId: v.organizationId, kind: v.kind,
        annualClp: v.kind === "COMBO" ? c.comboAnnualClp : c.planBaseAnnualClp,
        installments: c.installments, bagPublicNumber: v.bagPublicNumber,
        rtwCasesIncluded: v.kind === "COMBO" ? c.comboRtwCases : 0, crisisRetainerId: v.crisisRetainerId,
        validFrom: new Date(v.validFrom), validUntil: new Date(v.validUntil),
      },
      select: { id: true, annualClp: true },
    }),
  ).catch(mapDbError);
}
