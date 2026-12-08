import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { getProtocolCase, SchoolError } from "@/modules/education/application/school-service";
import { protocolGuidance, protocolName, protocolStatusLabel, stepNames, stepStateLabel } from "@/modules/education/domain/protocols";
import { IssueReferralButton, ProtocolNoteForm, ProtocolStepForm } from "@/modules/education/ui/school-forms";
import { loadSchool } from "../../load";
import { SchoolNav } from "../../school-nav";

export const metadata: Metadata = { title: "Caso de protocolo" };

export default async function CasePage({ params }: { params: Promise<{ schoolId: string; caseId: string }> }) {
  const { schoolId, caseId } = await params;
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/protocolos/${caseId}`);
  const c = await getProtocolCase(ctx, schoolId, caseId).catch((e) => { if (e instanceof SchoolError) notFound(); throw e; });

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="/protocolos" />
      <h1 className="font-display text-3xl font-bold">{protocolName[c.protocol]}</h1>
      <p className="mt-1">Estudiante {c.studentRef}{c.courseLabel ? ` · ${c.courseLabel}` : ""} · abierto {fmtDateTime(c.openedAt)} · <Badge>{protocolStatusLabel[c.status]}</Badge></p>
      {c.summary && <p className="mt-3 max-w-3xl">{c.summary}</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card>
            <CardTitle>Plazos</CardTitle>
            <ol className="mt-3 space-y-2">
              {stepNames.map((n, i) => (
                <li key={n} className="flex flex-wrap justify-between gap-2 border-b border-koinonos-border pb-2">
                  <span className="font-semibold">{n}</span>
                  <span>{c.done[i] ? `Hecho ${fmtDateTime(c.done[i])}` : `Vence ${fmtDateTime(c.dues[i])}`} · {stepStateLabel[c.steps[i]!]}</span>
                </li>
              ))}
            </ol>
          </Card>
          <Card>
            <CardTitle>Bitácora</CardTitle>
            <CardDescription>Registro inmutable de lo realizado.</CardDescription>
            {c.actions.length === 0 ? <p className="mt-3">Sin registros todavía.</p> : (
              <ol className="mt-3 space-y-3">
                {c.actions.map((a) => (
                  <li key={a.id} className="border-l-4 border-koinonos-secondary pl-3">
                    <p className="text-sm">{fmtDateTime(a.createdAt)}{a.step ? ` · ${stepNames[a.step - 1]}` : " · Nota"}</p>
                    <p className="whitespace-pre-wrap">{a.note}</p>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          {c.next && (
            <Card>
              <CardTitle>Siguiente paso</CardTitle>
              <div className="mt-3"><ProtocolStepForm schoolId={schoolId} caseId={c.id} step={c.next.step} /></div>
            </Card>
          )}
          <Alert tone={c.protocol === "SUICIDAL_BEHAVIOR" ? "warning" : "info"} title="Orientación">
            <ul className="list-disc pl-5">{protocolGuidance[c.protocol].map((g) => <li key={g}>{g}</li>)}</ul>
          </Alert>
          {c.status !== "CLOSED" && (
            <Card>
              <CardTitle>Derivación Fast-Track</CardTitle>
              {c.referrals.length > 0 && <p className="mt-2 text-sm">Códigos emitidos para este caso: {c.referrals.map((r) => `${r.referralCode} (${r.status === "REDEEMED" ? "usado" : r.status === "EXPIRED" ? "vencido" : "sin usar"})`).join(", ")}</p>}
              <div className="mt-3"><IssueReferralButton schoolId={schoolId} caseId={c.id} /></div>
            </Card>
          )}
          {c.status !== "CLOSED" && (
            <Card><ProtocolNoteForm schoolId={schoolId} caseId={c.id} /></Card>
          )}
        </div>
      </div>
    </div>
  );
}
