import { Badge } from "@/shared/ui/badge";
import { fmtDateTime } from "@/shared/lib/format";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { audienceText, type Audience } from "../domain/proposals";

export interface ProposalRow {
  id: string;
  audience: string;
  title: string;
  draftMd: string;
  rationale: string;
  expiresAt: Date;
  createdAt: Date;
  decision: { decision: string; note: string | null; decidedAt: Date } | null;
}

const decisionText: Record<string, string> = { APPROVED: "Aprobada", DISCARDED: "Descartada" };

/** Bandeja de propuestas del agente. Aprobar o descartar deja constancia; en la etapa 2 no se envía nada. */
export function ProposalList({ rows, now }: { rows: ProposalRow[]; now: Date }) {
  const pending = rows.filter((r) => !r.decision && r.expiresAt > now);
  const closed = rows.filter((r) => r.decision || r.expiresAt <= now);
  return (
    <div className="space-y-4">
      {pending.length === 0 ? (
        <p className="text-sm">No hay propuestas por revisar.</p>
      ) : (
        <ul className="space-y-3">
          {pending.map((r) => (
            <li key={r.id} className="rounded-[0.625rem] border border-koinonos-border p-4">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                <Badge>{audienceText[r.audience as Audience] ?? r.audience}</Badge>
                <span>Vence {fmtDateTime(r.expiresAt)}</span>
              </div>
              <p className="font-semibold">{r.title}</p>
              <p className="mt-2 whitespace-pre-wrap rounded-[0.5rem] bg-koinonos-tint-secondary p-3 text-sm">{r.draftMd}</p>
              <p className="mt-2 text-sm">Por qué: {r.rationale}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ActionButton path={`/api/admin/agente/propuestas/${r.id}`} body={{ decision: "APPROVED" }} label="Aprobar" confirm="¿Aprobar esta propuesta?" />
                <ActionButton path={`/api/admin/agente/propuestas/${r.id}`} body={{ decision: "DISCARDED" }} label="Descartar" variant="ghost" />
              </div>
            </li>
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <details className="rounded-[0.625rem] border border-koinonos-border p-3">
          <summary className="cursor-pointer text-sm">Decididas o vencidas (últimos 14 días): {closed.length}</summary>
          <ul className="mt-3 space-y-2 text-sm">
            {closed.map((r) => (
              <li key={r.id}>
                <span className="font-semibold">{r.decision ? decisionText[r.decision.decision] ?? r.decision.decision : "Vencida sin decidir"}</span>
                {r.decision ? ` el ${fmtDateTime(r.decision.decidedAt)}` : ""} · {r.title}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
