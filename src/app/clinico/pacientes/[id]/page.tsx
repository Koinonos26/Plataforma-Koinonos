import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate, fmtDateTime } from "@/shared/lib/format";
import { lookupHash } from "@/lib/security/crypto";
import { headers } from "next/headers";
import { clinicalRecord } from "@/config/koinonos.config";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { ChartError, getChart } from "@/modules/clinical/application/chart-service";
import { prescriptionKindLabel, prescriptionStateLabel } from "@/modules/clinical/domain/prescriptions";
import { MiCaminoChart } from "@/modules/patient-portal/ui/mi-camino-chart";
import { caminoMessage } from "@/modules/patient-portal/domain/rom";
import { kindLabel, modalityLabel, statusLabel } from "@/modules/scheduling/domain/agenda";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { AddendumForm, NoteEditor } from "@/modules/clinical/ui/note-editor";
import { CertificateForm, DiagnosisForm, PrescriptionForm, PsychometricForm } from "@/modules/clinical/ui/record-forms";
import { fieldLabel, type NoteFormat } from "@/modules/clinical/ui/note-fields";
import { getEpisodeView } from "@/modules/clinical/application/episode-service";
import { processSteps } from "@/modules/clinical/domain/episodes";
import { EpisodePanel, ProcessSummary } from "@/modules/clinical/ui/episode-panel";
import { patientOrigins, patientStatusShares } from "@/modules/institutions/application/institution-service";
import { describeOrigin } from "@/modules/institutions/domain/origins";

export const metadata: Metadata = { title: "Ficha clínica" };

const riskText: Record<string, string> = { SIN_RIESGO: "Sin riesgo", BAJO: "Bajo", MEDIO: "Medio", ALTO: "Alto" };
const formatText: Record<NoteFormat, string> = {
  SOAP: "Evolución SOAP", STRUCTURED: "Evolución estructurada", PSYCHOMETRIC_REPORT: "Informe psicométrico", SMA_INDIVIDUAL: "Evolución individual SMA",
};

function valueText(v: unknown): string {
  if (typeof v === "boolean") return v ? "Sí" : "No";
  if (typeof v === "string") return riskText[v] ?? v;
  return String(v ?? "");
}

export default async function FichaPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ cita?: string }> }) {
  const { ctx, can } = await clinicianContext("clinical.record.read");
  const { id } = await params;
  const { cita } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const h = await headers();
  const ip = (h.get("x-forwarded-for")?.split(",")[0] ?? "0.0.0.0").trim();
  let chart;
  try {
    chart = await getChart(ctx, id, lookupHash(ip, "audit:ip"));
  } catch (e) {
    if (e instanceof ChartError && e.code === "NOT_FOUND") notFound();
    throw e;
  }
  const p = chart.patient;
  const [view, origins, shares] = await Promise.all([getEpisodeView(ctx, id), patientOrigins(ctx, id).then((r) => r.map(describeOrigin)), patientStatusShares(ctx, id)]);
  const ep = view.episode;
  const steps = processSteps({
    consentComplete: chart.consentComplete,
    hasOpenEpisode: !!ep,
    sessionsDone: ep?.sessionsDone ?? 0,
    formulationSigned: !!ep?.formulation,
    formulationDraft: !!ep?.formulationDraft,
    activeGoals: ep?.goals.filter((g) => g.status === "ACTIVE").length ?? 0,
    planSigned: !!ep?.plan,
    planDraft: !!ep?.planDraft,
    sessionsSincePlan: ep?.sessionsSincePlan ?? 0,
  });
  const canWrite = can("clinical.record.write");
  const myDrafts = chart.notes.filter((n) => n.status === "DRAFT" && n.isMine);
  const signed = chart.notes.filter((n) => n.status === "SIGNED");
  const linkAppt = cita && chart.appointments.some((a) => a.id === cita && a.isMine) ? cita : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold">{p.fullName}</h1>
          <p>
            RUN {p.rutMasked} · {p.age} años ({fmtDate(p.birthDate)}) · {p.insurance === "ISAPRE" ? `Isapre ${p.isapreName ?? ""}` : p.insurance}
            {p.commune ? ` · ${p.commune}` : ""}
          </p>
          <p className="mt-1 flex flex-wrap gap-2">
            {p.isMinor && <Badge>NNA</Badge>}
            <Badge className={chart.consentComplete ? "" : "bg-koinonos-tint-accent"}>{chart.consentComplete ? "Consentimiento firmado" : "Falta consentimiento"}</Badge>
            {p.retentionUntil && <Badge>Custodia hasta {fmtDate(p.retentionUntil)}</Badge>}
          </p>
        </div>
        <a className="k-btn k-btn-ghost" href={`/api/clinico/pacientes/${p.id}/fhir`} download>Exportar HL7 FHIR</a>
      </div>

      {chart.alerts.length > 0 && (
        <div role="alert" className="rounded-[0.625rem] border-2 border-light-red bg-[#fdecea] p-4">
          <p className="font-display text-lg font-bold text-light-red">Alerta clínica</p>
          <ul className="mt-2 space-y-3">
            {chart.alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-semibold">{a.instrument}</span>: {a.reason}
                  {a.baseline !== null && ` (línea base ${a.baseline} → ${a.current})`} · {fmtDateTime(a.createdAt)} · {a.status === "OPEN" ? "Sin revisar" : "Revisada"}
                </span>
                {can("clinical.alerts.manage") && (
                  <span className="flex gap-2">
                    {a.status === "OPEN" && <ActionButton path={`/api/clinico/alertas/${a.id}`} body={{ status: "ACKNOWLEDGED" }} label="Marcar revisada" />}
                    <ActionButton path={`/api/clinico/alertas/${a.id}`} body={{ status: "RESOLVED" }} label="Resolver" variant="ghost" confirm="¿Cerrar la alerta?" />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {chart.incidents.length > 0 && (
        <Alert tone="warning" title="Eventos de seguridad registrados">
          <ul>{chart.incidents.map((i) => <li key={i.id}>{i.kind} · {fmtDateTime(i.createdAt)}{i.emergencyLineClicked ? ` · contactó ${i.emergencyLineClicked}` : ""}</li>)}</ul>
        </Alert>
      )}

      <ProcessSummary steps={steps} reason={ep?.reason ?? null} openedAt={ep?.openedAt ?? null} />

      {(origins.length > 0 || shares.length > 0) && (
        <Card>
          <CardTitle>Cómo llegó</CardTitle>
          <CardDescription>Institución o programa por el que ingresó. La institución no ve la ficha.</CardDescription>
          <ul className="mt-3 space-y-2">
            {origins.map((o, i) => (
              <li key={i} className="flex flex-wrap items-baseline justify-between gap-2">
                <span><span className="font-semibold">{o.title}:</span> {o.text}</span>
                <span className="text-sm text-koinonos-ink-soft">{fmtDate(o.since)}</span>
              </li>
            ))}
          </ul>
          {shares.length > 0 && (
            <p className="mt-3 border-t border-koinonos-border pt-3 text-sm">
              <span className="font-semibold">Retorno de estado autorizado:</span>{" "}
              {shares.map((x) => `${x.orgName} (por ${x.signerRole === "GUARDIAN" ? "su representante" : "el paciente"}, ${fmtDate(x.grantedAt)})`).join("; ")}.
              {" "}Esa institución ve solo si tiene hora agendada, está en atención o fue dado de alta.
            </p>
          )}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <EpisodePanel patientId={p.id} view={view} canWrite={canWrite} />

          <Card>
            <CardTitle>Mi Camino (ROM)</CardTitle>
            <CardDescription>{caminoMessage(chart.camino)}</CardDescription>
            <div className="mt-4"><MiCaminoChart series={chart.camino} emptyText="Sin mediciones ROM aún. Se envían 24 horas antes de las sesiones 1, 5 y 9." /></div>
          </Card>

          <Card>
            <CardTitle>Nueva evolución</CardTitle>
            <CardDescription>
              Al firmar, la evolución queda inmutable y con su huella SHA-256 (DS 41). Para corregir, agrega una adenda.
              {linkAppt && " Quedará asociada a la cita seleccionada."}
            </CardDescription>
            <div className="mt-4"><NoteEditor patientId={p.id} appointmentId={linkAppt} /></div>
          </Card>

          {myDrafts.map((d) => (
            <Card key={d.id}>
              <CardTitle>Borrador · {formatText[d.format]}</CardTitle>
              <CardDescription>Creado {fmtDateTime(d.createdAt)}. Solo tú lo ves hasta firmarlo.</CardDescription>
              <div className="mt-4"><NoteEditor patientId={p.id} draft={{ id: d.id, format: d.format, content: d.content }} /></div>
              <div className="mt-3"><ActionButton path={`/api/clinico/notas/${d.id}`} body={{ action: "discard" }} label="Descartar borrador" variant="ghost" confirm="¿Descartar este borrador?" /></div>
            </Card>
          ))}

          <Card>
            <CardTitle>Evoluciones firmadas</CardTitle>
            {signed.length === 0 ? <CardDescription>Aún no hay evoluciones firmadas.</CardDescription> : (
              <ol className="mt-4 space-y-6">
                {signed.map((n) => (
                  <li key={n.id} className="border-t border-koinonos-border pt-4">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{formatText[n.format]}</span>
                      <span className="text-sm">{n.authorName} · firmada {fmtDateTime(n.signedAt)}</span>
                      {!n.integrityOk && <Badge className="bg-[#fdecea] text-light-red">Integridad no verificada</Badge>}
                    </p>
                    <dl className="mt-2 space-y-2">
                      {Object.entries(n.content).filter(([, v]) => v !== "" && v !== null).map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-sm font-semibold">{fieldLabel(k)}</dt>
                          <dd className="whitespace-pre-wrap">{valueText(v)}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-2 break-all text-xs">SHA-256 {n.sha256}</p>
                    {n.addenda.length > 0 && (
                      <ul className="mt-3 space-y-2 border-l-4 border-koinonos-secondary pl-3">
                        {n.addenda.map((a) => (
                          <li key={a.id}>
                            <p className="text-sm font-semibold">Adenda · {a.authorName} · {fmtDateTime(a.signedAt)}{!a.integrityOk && " · integridad no verificada"}</p>
                            <p className="whitespace-pre-wrap">{a.text}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                    {can("clinical.record.write") && <details className="mt-3"><summary className="cursor-pointer font-semibold">Agregar adenda</summary><div className="mt-2"><AddendumForm noteId={n.id} /></div></details>}
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardTitle>Diagnósticos</CardTitle>
            {chart.diagnoses.length === 0 ? <CardDescription>Sin diagnósticos registrados.</CardDescription> : (
              <ul className="mt-3 space-y-2">
                {chart.diagnoses.map((d) => (
                  <li key={d.id} className={d.resolvedAt ? "opacity-70" : ""}>
                    <p><span className="font-semibold">{d.code}</span> {d.label} {d.isPrimary && <Badge>Principal</Badge>}</p>
                    <p className="text-sm">{d.system === "ICD10" ? "CIE-10" : "DSM-5-TR"} · {fmtDate(d.recordedAt)}{d.resolvedAt ? ` · resuelto ${fmtDate(d.resolvedAt)}` : ""}</p>
                    {!d.resolvedAt && <ActionButton path={`/api/clinico/diagnosticos/${d.id}`} label="Marcar resuelto" variant="link" confirm="¿Marcar como resuelto?" />}
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-4"><summary className="cursor-pointer font-semibold">Agregar diagnóstico</summary><div className="mt-3"><DiagnosisForm patientId={p.id} /></div></details>
          </Card>

          <Card>
            <CardTitle>Citas</CardTitle>
            <ul className="mt-3 space-y-2">
              {chart.appointments.slice(0, 12).map((a) => (
                <li key={a.id} className="text-sm">
                  <span className="font-semibold">{fmtDateTime(a.startsAt)}</span> · {kindLabel[a.serviceKind]} · {modalityLabel[a.modality]} · {statusLabel[a.status]}
                  {a.isMine && <> · <a className="underline" href={`/clinico/pacientes/${p.id}?cita=${a.id}`}>evolucionar esta cita</a></>}
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <CardTitle>Recetas</CardTitle>
            {chart.prescriptions.length === 0 ? <CardDescription>Sin recetas.</CardDescription> : (
              <ul className="mt-3 space-y-3">
                {chart.prescriptions.map((r) => (
                  <li key={r.id} className="text-sm">
                    <p className="font-semibold">
                      {prescriptionKindLabel[r.kind]} · {fmtDate(r.issuedAt)} · {r.isPermanent ? "tratamiento permanente" : `vence ${fmtDate(r.validUntil)}`}
                      {" "}<Badge>{prescriptionStateLabel[r.state]}</Badge>
                    </p>
                    <ul className="list-disc pl-5">{r.items.map((i, k) => <li key={k}>{i.drug} {i.presentation}: {i.dose}, {i.frequency}, {i.durationDays} días ({i.quantity})</li>)}</ul>
                    <p>Código {r.verificationCode} · {r.prescriberName}</p>
                    {r.state === "PENDIENTE_FEA" && r.isMine && <ActionButton path={`/api/clinico/recetas/${r.id}/firmar`} label="Enviar a firma electrónica" variant="ghost" />}
                  </li>
                ))}
              </ul>
            )}
            {can("clinical.prescribe") && chart.me.canPrescribe && chart.me.rnpiVerified ? (
              <details className="mt-4"><summary className="cursor-pointer font-semibold">Nueva receta</summary><div className="mt-3"><PrescriptionForm patientId={p.id} maxItems={clinicalRecord.prescriptionMaxItems} /></div></details>
            ) : (
              <p className="mt-3 text-sm">Solo médicos con RNPI verificado emiten recetas.</p>
            )}
          </Card>

          <Card>
            <CardTitle>Certificados e informes</CardTitle>
            {chart.certificates.length > 0 && (
              <ul className="mt-3 space-y-2 text-sm">
                {chart.certificates.map((c) => <li key={c.id}><span className="font-semibold">{c.kind}</span> · {fmtDate(c.issuedAt)} · código {c.verificationCode}</li>)}
              </ul>
            )}
            {chart.me.rnpiVerified ? (
              <details className="mt-4"><summary className="cursor-pointer font-semibold">Emitir documento</summary><div className="mt-3"><CertificateForm patientId={p.id} kinds={clinicalRecord.certificateKinds} /></div></details>
            ) : <p className="mt-3 text-sm">Requiere RNPI verificado.</p>}
          </Card>

          <Card>
            <CardTitle>Pruebas psicométricas</CardTitle>
            {chart.psychometric.length > 0 && (
              <ul className="mt-3 space-y-3 text-sm">
                {chart.psychometric.map((t) => (
                  <li key={t.id}>
                    <p className="font-semibold">{t.instrument} · {fmtDate(t.administeredAt)}</p>
                    <p>{t.scores.map((s) => `${s.scale}: ${s.value}`).join(" · ")}</p>
                    {t.interpretation && <p className="whitespace-pre-wrap">{t.interpretation}</p>}
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-4"><summary className="cursor-pointer font-semibold">Registrar resultados</summary><div className="mt-3"><PsychometricForm patientId={p.id} instruments={clinicalRecord.psychometricInstruments} /></div></details>
          </Card>
        </div>
      </div>
    </div>
  );
}
