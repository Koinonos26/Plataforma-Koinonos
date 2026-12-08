import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listOpenAlerts } from "@/modules/clinical/application/chart-service";
import { ActionButton } from "@/modules/clinical/ui/action-button";

export const metadata: Metadata = { title: "Alertas clínicas" };

export default async function AlertasPage() {
  const { ctx, role } = await clinicianContext("clinical.alerts.manage");
  const alerts = await listOpenAlerts(ctx);
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Alertas clínicas</h1>
      <Card>
        <CardTitle>Sin resolver</CardTitle>
        <CardDescription>
          Se generan cuando un cuestionario ROM empeora sobre el umbral o el ítem 9 del PHQ-9 es mayor que 0.
          {role === "MEDICAL_DIRECTOR" ? " Como director médico ves las alertas de todos los pacientes." : " Las ve también el director médico."}
        </CardDescription>
        {alerts.length === 0 ? <p className="mt-4">No hay alertas abiertas.</p> : (
          <ul className="mt-4 divide-y divide-koinonos-border">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-semibold">
                    <Link className="underline" href={`/clinico/pacientes/${a.patientId}` as "/clinico"}>{a.patientName}</Link>{" "}
                    <Badge className={a.status === "OPEN" ? "bg-[#fdecea] text-light-red" : ""}>{a.status === "OPEN" ? "Sin revisar" : "Revisada"}</Badge>
                  </p>
                  <p>{a.instrument}: {a.reason}{a.baseline !== null ? ` (${a.baseline} → ${a.current})` : ` (${a.current})`}</p>
                  <p className="text-sm">{fmtDateTime(a.createdAt)}</p>
                </div>
                <div className="flex gap-2">
                  {a.status === "OPEN" && <ActionButton path={`/api/clinico/alertas/${a.id}`} body={{ status: "ACKNOWLEDGED" }} label="Marcar revisada" />}
                  <ActionButton path={`/api/clinico/alertas/${a.id}`} body={{ status: "RESOLVED" }} label="Resolver" variant="ghost" confirm="¿Cerrar la alerta?" />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
