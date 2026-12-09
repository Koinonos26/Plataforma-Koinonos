/**
 * Agente de gestión, etapa 2: genera propuestas y registra decisiones.
 *
 * - generateProposals: corre en contexto SYSTEM junto al informe diario.
 * - decideProposal: una persona ADMIN o SUPER_ADMIN aprueba o descarta, a su
 *   nombre; la base rechaza decidir dos veces o sobre una propuesta vencida.
 * Aprobar no envía nada en esta etapa: deja constancia en la bitácora.
 */
import { withSystemContext } from "@/lib/db/jobs";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { appendAudit } from "@/modules/audit/application/append";
import { Candidates, planProposals } from "../domain/proposals";

export async function generateProposals(runId: string | null, now = new Date()): Promise<number> {
  return withSystemContext(async (tx) => {
    const rows = await tx.$queryRaw<{ c: unknown }[]>`SELECT platform.agent_proposal_candidates() AS c`;
    const candidates = Candidates.parse(rows[0]!.c);
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const recent = await tx.agentProposal.findMany({ where: { createdAt: { gte: since } }, select: { dedupKey: true } });
    const plan = planProposals(candidates, new Set(recent.map((r) => r.dedupKey)), now);
    if (plan.length > 0) {
      await tx.agentProposal.createMany({ data: plan.map((p) => ({ ...p, runId })) });
    }
    return plan.length;
  });
}

export class ProposalError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "ALREADY_DECIDED" | "EXPIRED") {
    super(code);
  }
}

export async function decideProposal(
  ctx: RlsContext & { userId: string },
  input: { proposalId: string; decision: "APPROVED" | "DISCARDED"; note?: string | null },
) {
  return withRlsContext(ctx, async (tx) => {
    const p = await tx.agentProposal.findUnique({
      where: { id: input.proposalId }, select: { id: true, kind: true, expiresAt: true, decision: { select: { id: true } } },
    });
    if (!p) throw new ProposalError("NOT_FOUND");
    if (p.decision) throw new ProposalError("ALREADY_DECIDED");
    if (p.expiresAt <= new Date()) throw new ProposalError("EXPIRED");
    const d = await tx.agentProposalDecision.create({
      data: { proposalId: p.id, decision: input.decision, note: input.note?.trim() || null, decidedBy: ctx.userId },
      select: { id: true },
    });
    await appendAudit(tx, {
      module: "SECURITY_ACCESS", action: input.decision === "APPROVED" ? "AGENT_PROPOSAL_APPROVED" : "AGENT_PROPOSAL_DISCARDED",
      entityType: "agent_proposal", entityId: p.id, metadata: { kind: p.kind },
    });
    return { decisionId: d.id };
  });
}

export async function listProposals(ctx: RlsContext, take = 100) {
  const since = new Date(Date.now() - 14 * 86_400_000);
  return withRlsContext(ctx, (tx) => tx.agentProposal.findMany({
    where: { createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take,
    select: {
      id: true, kind: true, audience: true, targetCode: true, title: true, draftMd: true, rationale: true, expiresAt: true, createdAt: true,
      decision: { select: { decision: true, note: true, decidedAt: true } },
    },
  }));
}
