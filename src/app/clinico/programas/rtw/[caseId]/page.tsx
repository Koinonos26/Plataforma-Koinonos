import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { fmtDate } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { enabledPrograms, listRtwCases } from "@/modules/ola1/application/programs-service";
import { rtwKindLabel, rtwKinds, rtwProgress, rtwStatusLabel } from "@/modules/ola1/domain/programs";
import { RtwCancelForm, RtwConsentForm, RtwMilestoneForm } from "@/modules/ola1/ui/program-forms";

export const metadata: Metadata = { title: "Retorno al Trabajo" };

export default async function RtwCasePage({ params }: { params: Promise<{ caseId: string }> }) {
  const { ctx } = await clinicianContext("clinical.record.read");
  if (!(await enabledPrograms()).rtw) return <Alert tone="info">Retorno al Trabajo aún no está habilitado.</Alert>;
  const { caseId } = await params;
  const c = (await listRtwCases(ctx)).find((x) => x.id === caseId);
  if (!c) notFound();
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });
  const p = rtwProgress(c.milestones, today);
  const ordered = [...c.milestones].sort((a, b) => rtwKinds.indexOf(a.kind) - rtwKinds.indexOf(b.kind) || a.seq - b.seq);
  const closed = c.status === "COMPLETED" || c.status === "CANCELLED";
  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/clinico/programas">← Programas</Link></p>
      <header>
        <h1 className="font-display text-3xl font-bold">Retorno al Trabajo · {c.name}</h1>
        <p>{fmtDate(c.startedOn)} al {fmtDate(c.endsOn)} · {p.coreDone} de {p.coreTotal} hitos de intervención · <Badge>{rtwStatusLabel[c.status as keyof typeof rtwStatusLabel]}</Badge></p>
      </header>
      <Card>
        <CardTitle>Hitos del protocolo</CardTitle>
        <CardDescription>La evaluación de preparación va primero. Los seguimientos se registran después de completar la intervención.</CardDescription>
        <ul className="mt-4 divide-y divide-koinonos-border">
          {ordered.map((m) => (
            <li key={`${m.kind}-${m.seq}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span>
                <strong>{rtwKindLabel[m.kind]}{m.kind === "PSYCHOTHERAPY" || m.kind === "TRIPARTITE" ? ` ${m.seq}` : ""}</strong>
                <span className="block text-sm">Fecha objetivo {fmtDate(m.dueOn)}{m.doneOn ? ` · realizado ${fmtDate(m.doneOn)}` : m.dueOn < today ? " · atrasado" : ""}</span>
              </span>
              {!m.doneOn && !closed && <RtwMilestoneForm caseId={c.id} kind={m.kind} seq={m.seq} />}
            </li>
          ))}
        </ul>
      </Card>
      {!closed && (
        <>
          <Card>
            <CardTitle>Información al empleador</CardTitle>
            <CardDescription>{c.employerOrgId ? "Con autorización, RR.HH. ve solo fechas e hitos con una referencia corta." : "Este caso no tiene empleador asociado."}</CardDescription>
            {c.employerOrgId && <div className="mt-4"><RtwConsentForm caseId={c.id} consent={c.employerShareConsent} /></div>}
          </Card>
          <Card><CardTitle>Cancelar el caso</CardTitle><div className="mt-4"><RtwCancelForm caseId={c.id} /></div></Card>
        </>
      )}
    </div>
  );
}
