import type { Metadata } from "next";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listArcopInbox } from "@/modules/clinical/application/fhir-export";
import { arcopCopy } from "@/modules/patient-portal/domain/arcop";
import { ArcopResolveForm } from "@/modules/clinical/ui/arcop-resolve-form";

export const metadata: Metadata = { title: "Solicitudes ARCOP" };

export default async function ArcopInboxPage() {
  const { ctx } = await clinicianContext("clinical.arcop.manage");
  const items = await listArcopInbox(ctx);
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Solicitudes ARCOP</h1>
      <CardDescription>Derechos de acceso, rectificación, supresión, oposición y portabilidad (Ley N° 21.719). Ordenadas por plazo de respuesta.</CardDescription>
      {items.length === 0 ? <Card><p>No hay solicitudes pendientes.</p></Card> : items.map((r) => (
        <Card key={r.id}>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {arcopCopy[r.kind].title} · {r.patientName}
            {r.overdue ? <Badge className="bg-[#fdecea] text-light-red">Plazo vencido</Badge> : <Badge>Vence {fmtDate(r.dueAt)}</Badge>}
            {r.status === "IN_REVIEW" && <Badge>En revisión</Badge>}
          </CardTitle>
          <CardDescription>Ingresada {fmtDate(r.createdAt)}{r.detail ? `: ${r.detail}` : ""}</CardDescription>
          <div className="mt-4"><ArcopResolveForm id={r.id} kind={r.kind} /></div>
        </Card>
      ))}
    </div>
  );
}
