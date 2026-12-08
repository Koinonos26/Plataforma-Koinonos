import type { Metadata } from "next";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { ArcopForm } from "@/modules/patient-portal/ui/arcop-form";
import { RevokeConsentButton } from "@/modules/patient-portal/ui/revoke-button";
import { listArcopRequests } from "@/modules/patient-portal/application/patient-service";
import { listConsents } from "@/modules/patient-portal/application/consent-service";
import { arcopCopy } from "@/modules/patient-portal/domain/arcop";

export const metadata: Metadata = { title: "Mis datos" };

const statusText = {
  RECEIVED: "Recibida",
  IN_REVIEW: "En revisión",
  FULFILLED: "Respondida",
  PARTIALLY_FULFILLED: "Respondida en parte",
  REJECTED_LEGAL_RETENTION: "No procede: custodia legal",
} as const;
const signerText = { PATIENT: "Paciente", LEGAL_REPRESENTATIVE: "Representante legal", MINOR_ASSENT: "Asentimiento del menor" } as const;
const fmt = (d: Date | null) => (d ? d.toLocaleDateString("es-CL", { timeZone: "America/Santiago" }) : "—");

export default async function ArcopPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const { ctx, patients, patient } = await portalContext((await searchParams).p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  const [requests, consents] = await Promise.all([listArcopRequests(ctx, patient.id), listConsents(ctx, patient.id)]);

  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/arcop" />
      <h1 className="font-display text-3xl font-bold">Mis datos personales</h1>
      <Alert tone="info" title="Tus derechos (Ley N° 21.719)">
        Puedes pedir acceso, rectificación, supresión, oposición o portabilidad de tus datos. La ficha clínica se conserva por ley durante 15 años desde la última atención y no puede eliminarse en ese plazo; sí puedes pedir una copia en cualquier momento.
      </Alert>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Nueva solicitud</CardTitle>
          <div className="mt-5"><ArcopForm patientId={patient.id} /></div>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardTitle>Mis solicitudes</CardTitle>
            {requests.length === 0 ? <CardDescription>No tienes solicitudes.</CardDescription> : (
              <ul className="mt-4 space-y-3">
                {requests.map((r) => (
                  <li key={r.id} className="border-t border-koinonos-border pt-3">
                    <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">{arcopCopy[r.kind].title}</span><Badge>{statusText[r.status]}</Badge></p>
                    <p className="text-sm">Ingresada el {fmt(r.createdAt)} · plazo de respuesta {fmt(r.dueAt)}</p>
                    {r.responseNote && <p className="mt-1 text-sm">{r.responseNote}</p>}
                    {r.exportSha256 && (
                      <p className="mt-2 text-sm">
                        <a className="k-btn k-btn-primary" href={`/api/arcop/${r.id}/export`} download>Descargar copia (HL7 FHIR)</a>
                        <span className="mt-1 block break-all text-xs">Huella SHA-256: {r.exportSha256}</span>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardTitle>Consentimientos</CardTitle>
            {consents.length === 0 ? <CardDescription>Aún no hay consentimientos firmados.</CardDescription> : (
              <ul className="mt-4 space-y-3">
                {consents.map((c) => (
                  <li key={c.id} className="border-t border-koinonos-border pt-3">
                    <p className="font-semibold">{signerText[c.signerRole]} · versión {c.template.version}</p>
                    <p className="text-sm">{c.status === "SIGNED" ? `Firmado el ${fmt(c.signedAt)}` : `Revocado el ${fmt(c.revokedAt)}`}</p>
                    {c.status === "SIGNED" && <div className="mt-2"><RevokeConsentButton consentId={c.id} /></div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
