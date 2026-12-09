/**
 * Episodio de atención, formulación de caso, plan clínico y objetivos.
 * Todo corre con el contexto RLS del profesional; la base vuelve a verificar
 * el equipo tratante, la inmutabilidad de lo firmado y el límite de objetivos.
 */
import { randomUUID } from "node:crypto";
import { withRlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import type { Prisma } from "@/generated/prisma/client";
import { appendAudit } from "@/modules/audit/application/append";
import { contentSha256 } from "../domain/notes";
import {
  DocSaveInput, EpisodeOpenInput, FormulationContent, GoalInput, GoalStatusInput, MAX_ACTIVE_GOALS, PlanContent,
  episodeReasonAad, formulationAad, goalAad, isFormulationSignable, isPlanSignable, planAad,
} from "../domain/episodes";
import { directoryNames, practitionerDirectory } from "./directory";
import { practitionerFor, type ClinicianCtx } from "./chart-service";

export class EpisodeError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND" | "EPISODE_ALREADY_OPEN" | "EPISODE_CLOSED" | "DRAFT_BY_OTHER"
      | "FORMULATION_INCOMPLETE" | "PLAN_INTERVENTIONS" | "PLAN_AGREEMENT" | "PLAN_GOALS"
      | "GOAL_LIMIT" | "GOAL_CLOSED",
  ) {
    super(code);
  }
}

const cipher = () => fieldCipher();
const keyVersionOf = (env: Uint8Array) => Buffer.from(env).readUInt16BE(1);

/* -------------------------------------------------------------------------- */
/* Lectura para el expediente                                                  */
/* -------------------------------------------------------------------------- */

export interface VersionedDoc<T> {
  id: string;
  version: number;
  status: "DRAFT" | "SIGNED";
  content: T;
  authorName: string;
  isMine: boolean;
  updatedAt: Date;
  signedAt: Date | null;
  integrityOk: boolean;
}

export interface EpisodeView {
  episode: {
    id: string;
    reason: string;
    openedAt: Date;
    openedByName: string;
    sessionsDone: number;
    sessionsSincePlan: number;
    formulation: VersionedDoc<FormulationContent> | null;
    formulationDraft: VersionedDoc<FormulationContent> | null;
    formulationVersions: number;
    plan: VersionedDoc<PlanContent> | null;
    planDraft: VersionedDoc<PlanContent> | null;
    planVersions: number;
    goals: { id: string; title: string; criterion: string; status: "ACTIVE" | "ACHIEVED" | "PARTIAL" | "DROPPED"; createdAt: Date; closedAt: Date | null }[];
  } | null;
  closedEpisodes: { id: string; openedAt: Date; closedAt: Date | null; closeReason: string | null }[];
}

type DocRow = { id: string; version: number; status: "DRAFT" | "SIGNED"; authorId: string; contentEnc: Uint8Array; contentSha256: string; updatedAt: Date; signedAt: Date | null };

async function decodeDoc<T>(row: DocRow | undefined, aad: string, names: Map<string, string>, meId: string): Promise<VersionedDoc<T> | null> {
  if (!row) return null;
  const content = JSON.parse(await cipher().decryptString(row.contentEnc, aad)) as T;
  return {
    id: row.id, version: row.version, status: row.status, content,
    authorName: names.get(row.authorId) ?? "Profesional", isMine: row.authorId === meId,
    updatedAt: row.updatedAt, signedAt: row.signedAt, integrityOk: contentSha256(content) === row.contentSha256,
  };
}

export async function getEpisodeView(ctx: ClinicianCtx, patientId: string): Promise<EpisodeView> {
  const data = await withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const episodes = await tx.careEpisode.findMany({ where: { patientId }, orderBy: { openedAt: "desc" }, take: 20 });
    const open = episodes.find((e) => e.status === "OPEN") ?? null;
    if (!open) return { me, episodes, open: null };
    const [formulations, plans, goals] = await Promise.all([
      tx.caseFormulation.findMany({ where: { episodeId: open.id }, orderBy: { version: "desc" } }),
      tx.treatmentPlan.findMany({ where: { episodeId: open.id }, orderBy: { version: "desc" } }),
      tx.treatmentGoal.findMany({ where: { episodeId: open.id }, orderBy: { createdAt: "asc" } }),
    ]);
    const lastPlan = plans.find((p) => p.status === "SIGNED");
    const [sessionsDone, sessionsSincePlan] = await Promise.all([
      tx.appointment.count({ where: { patientId, status: "COMPLETED", startsAt: { gte: open.openedAt } } }),
      lastPlan?.signedAt ? tx.appointment.count({ where: { patientId, status: "COMPLETED", startsAt: { gte: lastPlan.signedAt } } }) : Promise.resolve(0),
    ]);
    const authors = await practitionerDirectory(tx, [open.openedBy, ...formulations.map((f) => f.authorId), ...plans.map((p) => p.authorId)]);
    return { me, episodes, open: { row: open, formulations, plans, goals, sessionsDone, sessionsSincePlan, authors } };
  });

  const closedEpisodes = data.episodes.filter((e) => e.status === "CLOSED").map((e) => ({ id: e.id, openedAt: e.openedAt, closedAt: e.closedAt, closeReason: e.closeReason }));
  if (!data.open) return { episode: null, closedEpisodes };

  const o = data.open;
  const c = cipher();
  const names = directoryNames(o.authors);
  const fAad = formulationAad(patientId);
  const pAad = planAad(patientId);
  return {
    episode: {
      id: o.row.id,
      reason: await c.decryptString(o.row.reasonEnc, episodeReasonAad(patientId)),
      openedAt: o.row.openedAt,
      openedByName: names.get(o.row.openedBy) ?? "Profesional",
      sessionsDone: o.sessionsDone,
      sessionsSincePlan: o.sessionsSincePlan,
      formulation: await decodeDoc<FormulationContent>(o.formulations.find((f) => f.status === "SIGNED"), fAad, names, data.me.id),
      formulationDraft: await decodeDoc<FormulationContent>(o.formulations.find((f) => f.status === "DRAFT"), fAad, names, data.me.id),
      formulationVersions: o.formulations.filter((f) => f.status === "SIGNED").length,
      plan: await decodeDoc<PlanContent>(o.plans.find((p) => p.status === "SIGNED"), pAad, names, data.me.id),
      planDraft: await decodeDoc<PlanContent>(o.plans.find((p) => p.status === "DRAFT"), pAad, names, data.me.id),
      planVersions: o.plans.filter((p) => p.status === "SIGNED").length,
      goals: await Promise.all(o.goals.map(async (g) => ({
        id: g.id,
        title: await c.decryptString(g.titleEnc, goalAad(patientId, "title")),
        criterion: await c.decryptString(g.criterionEnc, goalAad(patientId, "criterion")),
        status: g.status, createdAt: g.createdAt, closedAt: g.closedAt,
      }))),
    },
    closedEpisodes,
  };
}

/* -------------------------------------------------------------------------- */
/* Escritura                                                                   */
/* -------------------------------------------------------------------------- */

export async function openEpisode(ctx: ClinicianCtx, patientId: string, raw: unknown): Promise<string> {
  const { reason } = EpisodeOpenInput.parse(raw);
  const reasonEnc = await cipher().encrypt(reason, episodeReasonAad(patientId));
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true } });
    if (!patient) throw new EpisodeError("NOT_FOUND");
    if (await tx.careEpisode.findFirst({ where: { patientId, status: "OPEN" }, select: { id: true } })) throw new EpisodeError("EPISODE_ALREADY_OPEN");
    const id = randomUUID();
    await tx.careEpisode.create({ data: { id, patientId, openedBy: me.id, reasonEnc } });
    await appendAudit(tx, { module: "CLINICAL", action: "EPISODE_OPENED", entityType: "care_episode", entityId: id, metadata: { patientId } });
    return id;
  });
}

async function openEpisodeFor(tx: Prisma.TransactionClient, episodeId: string) {
  const ep = await tx.careEpisode.findUnique({ where: { id: episodeId }, select: { id: true, patientId: true, status: true } });
  if (!ep) throw new EpisodeError("NOT_FOUND");
  if (ep.status !== "OPEN") throw new EpisodeError("EPISODE_CLOSED");
  return ep;
}

/** Operaciones comunes de formulación y plan (mismas columnas). */
interface DocDelegate {
  findFirst(args: unknown): Promise<{ id: string; authorId: string; contentSha256: string } | null>;
  aggregate(args: unknown): Promise<{ _max: { version: number | null } }>;
  create(args: unknown): Promise<unknown>;
  update(args: unknown): Promise<unknown>;
}

async function saveVersionedDoc(
  tx: Prisma.TransactionClient,
  delegate: DocDelegate,
  entityType: "case_formulation" | "treatment_plan",
  meId: string,
  episode: { id: string; patientId: string },
  content: unknown,
  aad: string,
  sign: boolean,
): Promise<{ id: string; version: number; status: "DRAFT" | "SIGNED" }> {
  const enc = await cipher().encrypt(JSON.stringify(content), aad);
  const sha = contentSha256(content);
  const status = sign ? "SIGNED" : "DRAFT";
  const signedAt = sign ? new Date() : null;
  const draft = await delegate.findFirst({ where: { episodeId: episode.id, status: "DRAFT" }, select: { id: true, authorId: true, contentSha256: true, version: true } }) as
    | { id: string; authorId: string; contentSha256: string; version: number } | null;
  const prefix = entityType === "case_formulation" ? "FORMULATION" : "PLAN";
  if (draft) {
    if (draft.authorId !== meId) throw new EpisodeError("DRAFT_BY_OTHER");
    await delegate.update({ where: { id: draft.id }, data: { contentEnc: enc, contentSha256: sha, keyVersion: keyVersionOf(enc), status, signedAt } });
    await appendAudit(tx, {
      module: "CLINICAL", action: sign ? `${prefix}_SIGNED` : `${prefix}_DRAFT_UPDATED`, entityType, entityId: draft.id,
      beforeHash: draft.contentSha256, afterHash: sha, metadata: { episodeId: episode.id, version: draft.version },
    });
    return { id: draft.id, version: draft.version, status };
  }
  const max = await delegate.aggregate({ where: { episodeId: episode.id }, _max: { version: true } });
  const version = (max._max.version ?? 0) + 1;
  const id = randomUUID();
  await delegate.create({
    data: { id, episodeId: episode.id, patientId: episode.patientId, version, authorId: meId, status, contentEnc: enc, contentSha256: sha, keyVersion: keyVersionOf(enc), signedAt },
  });
  await appendAudit(tx, {
    module: "CLINICAL", action: sign ? `${prefix}_SIGNED` : `${prefix}_DRAFTED`, entityType, entityId: id,
    afterHash: sha, metadata: { episodeId: episode.id, version },
  });
  return { id, version, status };
}

export async function saveFormulation(ctx: ClinicianCtx, episodeId: string, raw: unknown) {
  const { content, sign } = DocSaveInput(FormulationContent).parse(raw);
  if (sign && !isFormulationSignable(content)) throw new EpisodeError("FORMULATION_INCOMPLETE");
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const ep = await openEpisodeFor(tx, episodeId);
    return saveVersionedDoc(tx, tx.caseFormulation as unknown as DocDelegate, "case_formulation", me.id, ep, content, formulationAad(ep.patientId), sign);
  });
}

export async function savePlan(ctx: ClinicianCtx, episodeId: string, raw: unknown) {
  const { content, sign } = DocSaveInput(PlanContent).parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const ep = await openEpisodeFor(tx, episodeId);
    if (sign) {
      const goals = await tx.treatmentGoal.count({ where: { episodeId, status: "ACTIVE" } });
      const check = isPlanSignable(content, goals);
      if (!check.ok) throw new EpisodeError(check.reason === "GOALS" ? "PLAN_GOALS" : check.reason === "AGREEMENT" ? "PLAN_AGREEMENT" : "PLAN_INTERVENTIONS");
    }
    return saveVersionedDoc(tx, tx.treatmentPlan as unknown as DocDelegate, "treatment_plan", me.id, ep, content, planAad(ep.patientId), sign);
  });
}

export async function addGoal(ctx: ClinicianCtx, episodeId: string, raw: unknown): Promise<string> {
  const g = GoalInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const me = await practitionerFor(tx, ctx.userId);
    const ep = await openEpisodeFor(tx, episodeId);
    if ((await tx.treatmentGoal.count({ where: { episodeId, status: "ACTIVE" } })) >= MAX_ACTIVE_GOALS) throw new EpisodeError("GOAL_LIMIT");
    const id = randomUUID();
    const c = cipher();
    await tx.treatmentGoal.create({
      data: {
        id, episodeId, patientId: ep.patientId, createdBy: me.id,
        titleEnc: await c.encrypt(g.title, goalAad(ep.patientId, "title")),
        criterionEnc: await c.encrypt(g.criterion, goalAad(ep.patientId, "criterion")),
      },
    });
    await appendAudit(tx, { module: "CLINICAL", action: "GOAL_ADDED", entityType: "treatment_goal", entityId: id, metadata: { episodeId } });
    return id;
  });
}

export async function setGoalStatus(ctx: ClinicianCtx, goalId: string, raw: unknown): Promise<void> {
  const { status } = GoalStatusInput.parse(raw);
  await withRlsContext(ctx, async (tx) => {
    await practitionerFor(tx, ctx.userId);
    const g = await tx.treatmentGoal.findUnique({ where: { id: goalId }, select: { episodeId: true, status: true } });
    if (!g) throw new EpisodeError("NOT_FOUND");
    if (g.status !== "ACTIVE") throw new EpisodeError("GOAL_CLOSED");
    await openEpisodeFor(tx, g.episodeId);
    await tx.treatmentGoal.update({ where: { id: goalId }, data: { status, closedAt: new Date() } });
    await appendAudit(tx, { module: "CLINICAL", action: "GOAL_STATUS_CHANGED", entityType: "treatment_goal", entityId: goalId, metadata: { status } });
  });
}
