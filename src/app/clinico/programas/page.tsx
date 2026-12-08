import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { fmtDate, fmtDateTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listCarePatients } from "@/modules/clinical/application/chart-service";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { employerOptions, enabledPrograms, listCraftGroups, listCrisis, listRtwCases } from "@/modules/ola1/application/programs-service";
import { crisisEventLabel, crisisKindLabel, modalityLabel, rtwProgress, rtwStatusLabel, slaLabel, slaState } from "@/modules/ola1/domain/programs";
import { CraftGroupForm, RtwCaseForm } from "@/modules/ola1/ui/program-forms";

export const metadata: Metadata = { title: "Programas Ola 1" };

const off = (name: string) => <Alert tone="info">{name} aún no está habilitado. La administración lo enciende desde los feature flags cuando el programa se lance.</Alert>;

export default async function ProgramasPage() {
  const { ctx } = await clinicianContext("clinical.record.read");
  const on = await enabledPrograms();
  const [groups, cases, crisis, patients, employers] = await Promise.all([
    on.craft ? listCraftGroups(ctx) : [],
    on.rtw ? listRtwCases(ctx) : [],
    on.crisis ? listCrisis(ctx) : [],
    on.rtw ? listCarePatients(ctx) : [],
    on.rtw ? employerOptions(ctx) : [],
  ]);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });
  const openCrisis = crisis.filter((c) => !c.followupDoneOn);

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Programas Ola 1</h1>

      <Card>
        <CardTitle>Crisis y Duelo</CardTitle>
        <CardDescription>Primer contacto en menos de 24 horas hábiles desde la solicitud; seguimiento a 30 días del cierre.</CardDescription>
        {!on.crisis ? <div className="mt-4">{off("Crisis y Duelo")}</div> : openCrisis.length === 0 ? <p className="mt-3">No hay activaciones abiertas.</p> : (
          <ul className="mt-4 divide-y divide-koinonos-border">
            {openCrisis.map((c) => {
              const sla = slaState(c.slaDueAt, c.firstResponseAt);
              return (
                <li key={c.id} className="space-y-2 py-3">
                  <p className="flex flex-wrap items-center gap-2">
                    <strong>{c.orgName}</strong> · {crisisEventLabel[c.eventType as keyof typeof crisisEventLabel]} · {crisisKindLabel[c.kind as keyof typeof crisisKindLabel]}
                    <Badge className={sla === "VENCIDO" || sla === "INCUMPLIDO" ? "bg-red-100" : ""}>{slaLabel[sla]}</Badge>
                  </p>
                  <p className="text-sm">Solicitada {fmtDateTime(c.requestedAt)} · vence {fmtDateTime(c.slaDueAt)}{c.sites.length ? ` · ${c.sites.join(", ")}` : ""}</p>
                  <p>{c.summary}</p>
                  <div className="flex flex-wrap gap-2">
                    {!c.firstResponseAt && <ActionButton path={`/api/clinico/programas/crisis/${c.id}`} body={{ action: "RESPOND" }} label="Registrar primer contacto" />}
                    {c.firstResponseAt && !c.closedAt && <ActionButton path={`/api/clinico/programas/crisis/${c.id}`} body={{ action: "CLOSE" }} label="Cerrar intervención" confirm="Confirmar cierre" variant="ghost" />}
                    {c.closedAt && !c.followupDoneOn && <ActionButton path={`/api/clinico/programas/crisis/${c.id}`} body={{ action: "FOLLOWUP" }} label={`Registrar seguimiento (vence ${fmtDate(c.followupDueOn)})`} variant="ghost" />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <CardTitle>Retorno al Trabajo</CardTitle>
        <CardDescription>Protocolo OMS de 8 semanas por persona que vuelve de una licencia por salud mental.</CardDescription>
        {!on.rtw ? <div className="mt-4">{off("Retorno al Trabajo")}</div> : (
          <>
            {cases.length === 0 ? <p className="mt-3">No tienes casos.</p> : (
              <ul className="mt-4 divide-y divide-koinonos-border">
                {cases.map((c) => {
                  const p = rtwProgress(c.milestones, today);
                  return (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <Link className="font-semibold underline" href={`/clinico/programas/rtw/${c.id}`}>{c.name}</Link>
                      <span className="flex flex-wrap gap-2 text-sm">
                        <span>{fmtDate(c.startedOn)} – {fmtDate(c.endsOn)}</span>
                        <span>{p.coreDone}/{p.coreTotal} hitos</span>
                        {p.overdue > 0 && <Badge className="bg-red-100">{p.overdue} atrasados</Badge>}
                        <Badge>{rtwStatusLabel[c.status as keyof typeof rtwStatusLabel]}</Badge>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {patients.length > 0 && (
              <details className="mt-6"><summary className="cursor-pointer font-semibold">Abrir un caso</summary>
                <div className="mt-4"><RtwCaseForm patients={patients.map((p) => ({ id: p.id, fullName: p.fullName }))} employers={employers} /></div>
              </details>
            )}
          </>
        )}
      </Card>

      <Card>
        <CardTitle>Grupos CRAFT para familias</CardTitle>
        <CardDescription>Entrenamiento para familiares de personas con consumo problemático. El familiar es quien participa; su ser querido no se registra.</CardDescription>
        {!on.craft ? <div className="mt-4">{off("CRAFT")}</div> : (
          <>
            {groups.length === 0 ? <p className="mt-3">No hay grupos.</p> : (
              <ul className="mt-4 divide-y divide-koinonos-border">
                {groups.map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <Link className="font-semibold underline" href={`/clinico/programas/craft/${g.id}`}>{g.title}</Link>
                    <span className="flex flex-wrap gap-2 text-sm">
                      <span>Desde {fmtDate(g.startsOn)}</span><span>{g._count.enrollments}/{g.capacity} cupos</span>
                      <span>{modalityLabel[g.modality as keyof typeof modalityLabel]}</span>
                      <Badge>{g.status === "OPEN" ? "Inscripciones abiertas" : g.status === "RUNNING" ? "En curso" : "Cerrado"}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-6"><summary className="cursor-pointer font-semibold">Crear un grupo</summary><div className="mt-4"><CraftGroupForm /></div></details>
          </>
        )}
      </Card>
    </div>
  );
}
