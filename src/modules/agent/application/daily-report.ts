/**
 * Agente de gestión, etapa 1: informe diario de solo lectura.
 *
 * 1. Toma la fotografía seudonimizada (platform.agent_snapshot, contexto SYSTEM).
 * 2. Si hay un modelo configurado, le pide redactar el informe; si falla, se
 *    niega o el texto no pasa el filtro de privacidad, usa el informe automático.
 * 3. Guarda la ejecución en platform.agent_runs (solo inserción).
 *
 * 4. Deja propuestas en la bandeja (etapa 2) para que una persona las apruebe.
 *
 * No envía mensajes ni modifica datos: el envío llega en la etapa 3.
 */
import { withSystemContext } from "@/lib/db/jobs";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { appendAudit } from "@/modules/audit/application/append";
import { AgentSnapshot, SYSTEM_PROMPT, acceptModelReport, fallbackReport, userPrompt } from "../domain/report";
import { configuredModel, ModelError, type AgentModel } from "../infrastructure/model";
import { generateProposals } from "./proposals";

export interface DailyReportResult {
  job: "agent-daily";
  runId: string;
  status: "OK" | "FALLBACK";
  model: string | null;
  /** Propuestas nuevas dejadas en la bandeja (etapa 2); null si la generación falló. */
  proposals: number | null;
}

export interface ComposeResult {
  status: "OK" | "FALLBACK";
  model: string | null;
  reportMd: string;
  inputTokens: number | null;
  outputTokens: number | null;
  note: string | null;
}

/** Redacta el informe a partir de la fotografía. Nunca lanza: ante cualquier problema vuelve al informe automático. */
export async function composeReport(snapshot: AgentSnapshot, model: AgentModel | null): Promise<ComposeResult> {
  const fallback = (note: string | null): ComposeResult => ({
    status: "FALLBACK", model: model?.name ?? null, reportMd: fallbackReport(snapshot), inputTokens: null, outputTokens: null, note,
  });
  if (!model) return fallback("SIN_MODELO");
  try {
    const r = await model.generate(SYSTEM_PROMPT, userPrompt(snapshot));
    const checked = acceptModelReport(r.text);
    if (!checked.ok) return { ...fallback(`DESCARTADO_${checked.reason}`), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    return { status: "OK", model: model.name, reportMd: checked.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens, note: null };
  } catch (e) {
    const code = e instanceof ModelError ? e.code : "ERROR";
    console.error("[agente] el modelo falló; se usa el informe automático", code);
    return fallback(`MODELO_${code}`);
  }
}

export async function runDailyReport(opts: { requestedBy?: string; model?: AgentModel | null } = {}): Promise<DailyReportResult> {
  const startedAt = new Date();
  const raw = await withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ s: unknown }[]>`SELECT platform.agent_snapshot() AS s`;
    return rows[0]!.s;
  });
  const snapshot = AgentSnapshot.parse(raw);
  const model = opts.model === undefined ? configuredModel() : opts.model;
  const r = await composeReport(snapshot, model);
  const runId = await withSystemContext(async (tx) => {
    const run = await tx.agentRun.create({
      data: {
        status: r.status, model: r.model, snapshot: snapshot as object, reportMd: r.reportMd,
        inputTokens: r.inputTokens, outputTokens: r.outputTokens, note: r.note,
        requestedBy: opts.requestedBy ?? null, startedAt,
      },
      select: { id: true },
    });
    return run.id;
  });
  // Etapa 2: propuestas en bandeja. Si fallan, el informe ya quedó guardado.
  let proposals: number | null = null;
  try {
    proposals = await generateProposals(runId);
  } catch (e) {
    console.error("[agente] no se pudieron generar propuestas", e instanceof Error ? e.message : e);
  }
  return { job: "agent-daily", runId, status: r.status, model: r.model, proposals };
}

/** "Generar ahora" desde /admin/agente: deja constancia en la bitácora de quién lo pidió. */
export async function requestDailyReport(ctx: RlsContext & { userId: string }): Promise<DailyReportResult> {
  const result = await runDailyReport({ requestedBy: ctx.userId });
  await withRlsContext(ctx, (tx) => appendAudit(tx, {
    module: "SECURITY_ACCESS", action: "AGENT_REPORT_REQUESTED", entityType: "agent_run", entityId: result.runId,
    metadata: { status: result.status, model: result.model },
  }));
  return result;
}

export async function listRuns(ctx: RlsContext, take = 30) {
  return withRlsContext(ctx, (tx) => tx.agentRun.findMany({
    orderBy: { finishedAt: "desc" }, take,
    select: { id: true, status: true, model: true, reportMd: true, inputTokens: true, outputTokens: true, note: true, requestedBy: true, finishedAt: true },
  }));
}

export const agentJobs = {
  "agent-daily": () => runDailyReport(),
};
