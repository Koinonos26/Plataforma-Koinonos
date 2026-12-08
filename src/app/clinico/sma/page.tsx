import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { practitionerAgenda } from "@/modules/scheduling/application/agenda-service";
import { SmaCreateForm } from "@/modules/scheduling/ui/sma-create-form";

export const metadata: Metadata = { title: "Consultas grupales SMA" };

export default async function SmaListPage() {
  const { ctx } = await clinicianContext("clinical.sma");
  const now = new Date();
  const { sma } = await practitionerAgenda(ctx, new Date(now.getTime() - 14 * 86_400_000), new Date(now.getTime() + 60 * 86_400_000));
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Consultas médicas grupales (SMA)</h1>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Nueva SMA</CardTitle>
          <CardDescription>60 minutos, entre 6 y 8 pacientes adultos con plan MEV. Cada persona tiene un turno individual de 4 minutos y su propia evolución y boleta.</CardDescription>
          <div className="mt-4"><SmaCreateForm /></div>
        </Card>
        <Card>
          <CardTitle>Mis SMA</CardTitle>
          {sma.length === 0 ? <CardDescription>No hay sesiones grupales programadas.</CardDescription> : (
            <ul className="mt-3 divide-y divide-koinonos-border">
              {sma.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-semibold">{fmtDateTime(s.startsAt)} · {s.topic}</p>
                    <p className="flex gap-2"><Badge>{s.seatsTaken}/{s.maxPatients} inscritos</Badge>{s.closedAt && <Badge>Cerrada</Badge>}</p>
                  </div>
                  <Link className="k-btn k-btn-primary" href={`/clinico/sma/${s.id}` as "/clinico"}>{s.closedAt ? "Ver" : "Abrir sala"}</Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
