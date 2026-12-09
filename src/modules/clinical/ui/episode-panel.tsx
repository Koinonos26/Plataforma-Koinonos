import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate, fmtDateTime } from "@/shared/lib/format";
import type { EpisodeView } from "../application/episode-service";
import { formulationFields, frequencyLabel, goalStatusLabel, MAX_ACTIVE_GOALS, type ProcessStep } from "../domain/episodes";
import { ActionButton } from "./action-button";
import { FormulationForm, GoalForm, OpenEpisodeForm, PlanForm } from "./episode-forms";

const toneStyle: Record<ProcessStep["tone"], { mark: string; cls: string; sr: string }> = {
  late: { mark: "!", cls: "bg-light-red text-white", sr: "Atrasado" },
  pending: { mark: "○", cls: "bg-koinonos-tint-accent text-koinonos-primary", sr: "Pendiente" },
  done: { mark: "✓", cls: "bg-koinonos-tint-secondary text-koinonos-primary", sr: "Listo" },
};

/** Portada del expediente: dónde está el proceso y qué falta, lo atrasado primero. */
export function ProcessSummary({ steps, reason, openedAt }: { steps: ProcessStep[]; reason: string | null; openedAt: Date | null }) {
  return (
    <Card>
      <CardTitle>Proceso terapéutico</CardTitle>
      {reason && openedAt && (
        <CardDescription>
          Motivo de consulta (episodio abierto el {fmtDate(openedAt)}): <q className="italic">{reason}</q>
        </CardDescription>
      )}
      <ul className="mt-3 space-y-2">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-3">
            <span aria-hidden className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-bold ${toneStyle[s.tone].cls}`}>{toneStyle[s.tone].mark}</span>
            <span><span className="sr-only">{toneStyle[s.tone].sr}: </span>{s.text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DocMeta({ label, doc }: { label: string; doc: { version: number; authorName: string; signedAt: Date | null; integrityOk: boolean } }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-semibold">{label} · versión {doc.version}</span>
      <span>{doc.authorName}{doc.signedAt ? ` · firmada ${fmtDateTime(doc.signedAt)}` : ""}</span>
      {!doc.integrityOk && <Badge className="bg-[#fdecea] text-light-red">Integridad no verificada</Badge>}
    </p>
  );
}

export function EpisodePanel({ patientId, view, canWrite }: { patientId: string; view: EpisodeView; canWrite: boolean }) {
  const ep = view.episode;
  if (!ep) {
    return (
      <Card>
        <CardTitle>Episodio de atención</CardTitle>
        <CardDescription>
          El episodio agrupa ingreso, formulación, plan, sesiones y alta. Las evoluciones que escribas desde ahora quedarán dentro de él.
          {view.closedEpisodes.length > 0 && ` Este paciente tiene ${view.closedEpisodes.length} ${view.closedEpisodes.length === 1 ? "episodio anterior cerrado" : "episodios anteriores cerrados"}.`}
        </CardDescription>
        {canWrite && <div className="mt-4"><OpenEpisodeForm patientId={patientId} /></div>}
      </Card>
    );
  }

  const active = ep.goals.filter((g) => g.status === "ACTIVE");
  const closed = ep.goals.filter((g) => g.status !== "ACTIVE");
  const fDraftByOther = ep.formulationDraft && !ep.formulationDraft.isMine;
  const pDraftByOther = ep.planDraft && !ep.planDraft.isMine;

  return (
    <>
      <Card>
        <CardTitle>Formulación de caso</CardTitle>
        {ep.formulation ? (
          <div className="mt-3 space-y-3">
            <DocMeta label="Formulación" doc={ep.formulation} />
            <dl className="space-y-2">
              {formulationFields.filter((f) => ep.formulation!.content[f.key]).map((f) => (
                <div key={f.key}>
                  <dt className="text-sm font-semibold">{f.label}</dt>
                  <dd className="whitespace-pre-wrap">{ep.formulation!.content[f.key]}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : <CardDescription>Aún no hay una formulación firmada. Debe quedar firmada al cerrar la sesión 3.</CardDescription>}
        {canWrite && (fDraftByOther ? (
          <p className="mt-3 text-sm">{ep.formulationDraft!.authorName} tiene un borrador de la versión {ep.formulationDraft!.version} en curso.</p>
        ) : (
          <details className="mt-4" open={!ep.formulation || !!ep.formulationDraft}>
            <summary className="cursor-pointer font-semibold">
              {ep.formulationDraft ? `Seguir el borrador (versión ${ep.formulationDraft.version})` : ep.formulation ? "Actualizar la formulación (nueva versión)" : "Escribir la formulación"}
            </summary>
            <div className="mt-3">
              <FormulationForm
                episodeId={ep.id}
                initial={ep.formulationDraft?.content ?? ep.formulation?.content ?? null}
                nextVersion={ep.formulationDraft?.version ?? ep.formulationVersions + 1}
              />
            </div>
          </details>
        ))}
      </Card>

      <Card>
        <CardTitle>Objetivos terapéuticos</CardTitle>
        <CardDescription>De 1 a {MAX_ACTIVE_GOALS} objetivos en curso, acordados con el paciente y con un criterio observable de logro. El texto no se edita: si cambia, se cierra y se crea otro.</CardDescription>
        {active.length > 0 && (
          <ol className="mt-3 space-y-3">
            {active.map((g, i) => (
              <li key={g.id} className="rounded-[0.625rem] border border-koinonos-border p-3">
                <p className="font-semibold">{i + 1}. {g.title}</p>
                <p className="text-sm">Logrado cuando: {g.criterion}</p>
                <p className="text-sm">Desde {fmtDate(g.createdAt)}</p>
                {canWrite && (
                  <span className="mt-2 flex flex-wrap gap-2">
                    <ActionButton path={`/api/clinico/objetivos/${g.id}`} body={{ status: "ACHIEVED" }} label="Logrado" variant="ghost" confirm="¿Marcar como logrado?" />
                    <ActionButton path={`/api/clinico/objetivos/${g.id}`} body={{ status: "PARTIAL" }} label="Logro parcial" variant="ghost" confirm="¿Cerrar con logro parcial?" />
                    <ActionButton path={`/api/clinico/objetivos/${g.id}`} body={{ status: "DROPPED" }} label="Descartar" variant="link" confirm="¿Descartar este objetivo?" />
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        {closed.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold">Objetivos cerrados ({closed.length})</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {closed.map((g) => <li key={g.id}>{g.title} · <Badge>{goalStatusLabel[g.status]}</Badge> {g.closedAt ? fmtDate(g.closedAt) : ""}</li>)}
            </ul>
          </details>
        )}
        {canWrite && active.length < MAX_ACTIVE_GOALS && (
          <details className="mt-4" open={active.length === 0}>
            <summary className="cursor-pointer font-semibold">Agregar objetivo</summary>
            <div className="mt-3"><GoalForm episodeId={ep.id} /></div>
          </details>
        )}
      </Card>

      <Card>
        <CardTitle>Plan de tratamiento</CardTitle>
        {ep.plan ? (
          <div className="mt-3 space-y-2">
            <DocMeta label="Plan" doc={ep.plan} />
            <p className="whitespace-pre-wrap">{ep.plan.content.interventions}</p>
            <p className="text-sm">
              {frequencyLabel[ep.plan.content.frequency]} · {ep.plan.content.estimatedSessions} sesiones estimadas
              {ep.plan.content.measures.length > 0 && ` · ROM: ${ep.plan.content.measures.join(", ").replace("PHQ9", "PHQ-9").replace("GAD7", "GAD-7").replace("BAT12", "BAT-12")}`}
              {ep.plan.content.otherMeasures && ` · ${ep.plan.content.otherMeasures}`}
            </p>
            <p className="text-sm">Acordado con el paciente · {ep.sessionsSincePlan} {ep.sessionsSincePlan === 1 ? "sesión" : "sesiones"} desde esta versión</p>
          </div>
        ) : <CardDescription>Aún no hay un plan firmado.</CardDescription>}
        {canWrite && (pDraftByOther ? (
          <p className="mt-3 text-sm">{ep.planDraft!.authorName} tiene un borrador de la versión {ep.planDraft!.version} en curso.</p>
        ) : (
          <details className="mt-4" open={!ep.plan || !!ep.planDraft}>
            <summary className="cursor-pointer font-semibold">
              {ep.planDraft ? `Seguir el borrador (versión ${ep.planDraft.version})` : ep.plan ? "Actualizar el plan (nueva versión)" : "Escribir el plan"}
            </summary>
            <div className="mt-3">
              <PlanForm episodeId={ep.id} initial={ep.planDraft?.content ?? ep.plan?.content ?? null} nextVersion={ep.planDraft?.version ?? ep.planVersions + 1} activeGoals={active.length} />
            </div>
          </details>
        ))}
      </Card>
    </>
  );
}
