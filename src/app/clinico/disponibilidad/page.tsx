import type { Metadata } from "next";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDay, fmtTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { myAvailability } from "@/modules/scheduling/application/agenda-service";
import { kindLabel, modalityLabel } from "@/modules/scheduling/domain/agenda";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { AvailabilityForm } from "@/modules/scheduling/ui/availability-form";

export const metadata: Metadata = { title: "Disponibilidad" };

export default async function DisponibilidadPage() {
  const { ctx } = await clinicianContext();
  const now = new Date();
  const blocks = await myAvailability(ctx, now, new Date(now.getTime() + 90 * 86_400_000));
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Mi disponibilidad</h1>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Nuevo bloque</CardTitle>
          <CardDescription>Los pacientes ven horas dentro de tus bloques según la duración de cada atención, con al menos 2 horas de anticipación.</CardDescription>
          <div className="mt-4"><AvailabilityForm /></div>
        </Card>
        <Card>
          <CardTitle>Próximos 90 días</CardTitle>
          {blocks.length === 0 ? <CardDescription>No has publicado bloques.</CardDescription> : (
            <ul className="mt-3 divide-y divide-koinonos-border">
              {blocks.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-semibold first-letter:uppercase">{fmtDay(b.startsAt)} · {fmtTime(b.startsAt)}–{fmtTime(b.endsAt)}</p>
                    <p className="text-sm">{modalityLabel[b.modality]} · {b.serviceKinds.map((k) => kindLabel[k]).join(", ")}</p>
                    {!b.isPublic && <Badge>Privado</Badge>}
                  </div>
                  <ActionButton path={`/api/clinico/disponibilidad/${b.id}`} label="Eliminar" variant="ghost" confirm="¿Eliminar el bloque?" />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
