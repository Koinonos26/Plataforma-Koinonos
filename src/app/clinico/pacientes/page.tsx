import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listCarePatients } from "@/modules/clinical/application/chart-service";

export const metadata: Metadata = { title: "Pacientes" };

const insuranceLabel: Record<string, string> = { FONASA: "Fonasa", ISAPRE: "Isapre", NONE: "Sin previsión", OTHER: "Otra" };

export default async function PacientesPage() {
  const { ctx, role } = await clinicianContext("clinical.record.read");
  const patients = await listCarePatients(ctx);
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Pacientes</h1>
      <Card>
        <CardTitle>{role === "MEDICAL_DIRECTOR" ? "Todas las fichas" : "Mi equipo de cuidado"}</CardTitle>
        <CardDescription>
          Solo ves fichas con relación de cuidado activa (la base de datos lo exige). Cada apertura de ficha queda registrada en la bitácora de auditoría.
        </CardDescription>
        {patients.length === 0 ? (
          <p className="mt-4">Aún no tienes pacientes. Aparecerán cuando reserven una hora contigo.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left">
              <caption className="sr-only">Pacientes con relación de cuidado</caption>
              <thead>
                <tr className="border-b border-koinonos-border">
                  <th scope="col" className="py-2 pr-3">Nombre</th>
                  <th scope="col" className="py-2 pr-3">Edad</th>
                  <th scope="col" className="py-2 pr-3">Previsión</th>
                  <th scope="col" className="py-2 pr-3">Próxima cita</th>
                  <th scope="col" className="py-2">Alertas</th>
                </tr>
              </thead>
              <tbody>
                {patients.map((p) => (
                  <tr key={p.id} className="border-b border-koinonos-border">
                    <th scope="row" className="py-3 pr-3 font-semibold">
                      <Link className="underline" href={`/clinico/pacientes/${p.id}` as "/clinico"}>{p.fullName}</Link>
                      {p.isLead && <span className="ml-2 text-sm font-normal">(tratante principal)</span>}
                    </th>
                    <td className="py-3 pr-3">{p.age} años{p.age < 18 && <Badge className="ml-2">NNA</Badge>}</td>
                    <td className="py-3 pr-3">{insuranceLabel[p.insurance] ?? p.insurance}</td>
                    <td className="py-3 pr-3">{fmtDateTime(p.nextAppointment)}</td>
                    <td className="py-3">{p.openAlerts > 0 ? <Badge className="bg-[#fdecea] text-light-red">{p.openAlerts}</Badge> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
