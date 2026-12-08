import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { dayKey, fmtDay, fmtTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listOpenAlerts } from "@/modules/clinical/application/chart-service";
import { practitionerAgenda } from "@/modules/scheduling/application/agenda-service";
import { kindLabel, modalityLabel, statusLabel } from "@/modules/scheduling/domain/agenda";
import { AppointmentActions } from "@/modules/scheduling/ui/appointment-actions";

export const metadata: Metadata = { title: "Agenda" };

export default async function ClinicoHome({ searchParams }: { searchParams: Promise<{ desde?: string }> }) {
  const { ctx, name } = await clinicianContext();
  const sp = await searchParams;
  const start = sp.desde && /^\d{4}-\d{2}-\d{2}$/.test(sp.desde) ? new Date(`${sp.desde}T00:00:00-03:00`) : new Date(new Date().setHours(0, 0, 0, 0));
  const end = new Date(start.getTime() + 7 * 86_400_000);
  const [agenda, alerts] = await Promise.all([practitionerAgenda(ctx, start, end), listOpenAlerts(ctx)]);
  const red = alerts.filter((a) => a.status === "OPEN");

  const days = new Map<string, typeof agenda.items>();
  for (const it of agenda.items) {
    const k = dayKey(it.startsAt);
    days.set(k, [...(days.get(k) ?? []), it]);
  }
  const prev = new Date(start.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const next = end.toISOString().slice(0, 10);
  const now = new Date();

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Hola, {name.split(" ")[0]}</h1>

      {red.length > 0 && (
        <div role="alert" className="rounded-[0.625rem] border-2 border-light-red bg-[#fdecea] p-4">
          <p className="font-display text-lg font-bold text-light-red">
            {red.length === 1 ? "1 alerta clínica sin revisar" : `${red.length} alertas clínicas sin revisar`}
          </p>
          <ul className="mt-2 space-y-1">
            {red.slice(0, 5).map((a) => (
              <li key={a.id}>
                <Link className="font-semibold underline" href={`/clinico/pacientes/${a.patientId}` as "/clinico"}>{a.patientName}</Link>: {a.reason}
              </li>
            ))}
          </ul>
          <Link className="k-btn k-btn-primary mt-3" href="/clinico/alertas">Ver todas las alertas</Link>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold">Agenda de la semana</h2>
        <div className="flex gap-2">
          <Link className="k-btn k-btn-ghost" href={`/clinico?desde=${prev}` as "/clinico"}>Semana anterior</Link>
          <Link className="k-btn k-btn-ghost" href={`/clinico?desde=${next}` as "/clinico"}>Semana siguiente</Link>
        </div>
      </div>

      {agenda.sma.length > 0 && (
        <Card>
          <CardTitle>Consultas grupales (SMA)</CardTitle>
          <ul className="mt-3 space-y-2">
            {agenda.sma.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3">
                <span className="font-semibold">{fmtDay(s.startsAt)} · {fmtTime(s.startsAt)}</span>
                <span>{s.topic}</span>
                <Badge>{s.seatsTaken}/{s.maxPatients} inscritos</Badge>
                {s.closedAt ? <Badge>Cerrada</Badge> : <Link className="k-btn k-btn-primary" href={`/clinico/sma/${s.id}` as "/clinico"}>Abrir sala</Link>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {days.size === 0 ? (
        <Alert tone="info">
          No tienes atenciones esta semana. <Link className="font-semibold underline" href="/clinico/disponibilidad">Publica tu disponibilidad</Link> para que los pacientes reserven.
        </Alert>
      ) : (
        [...days.entries()].map(([k, items]) => (
          <Card key={k}>
            <CardTitle className="capitalize">{fmtDay(items[0]!.startsAt)}</CardTitle>
            <ul className="mt-3 divide-y divide-koinonos-border">
              {items.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div>
                    <p className="font-semibold">
                      {fmtTime(a.startsAt)}–{fmtTime(a.endsAt)} ·{" "}
                      <Link className="underline" href={`/clinico/pacientes/${a.patientId}` as "/clinico"}>{a.patientName}</Link>
                    </p>
                    <p className="text-sm">{kindLabel[a.serviceKind]} · {modalityLabel[a.modality]} · sesión {a.sessionNumber}</p>
                    <p className="mt-1 flex flex-wrap gap-2">
                      <Badge>{statusLabel[a.status]}</Badge>
                      {a.status === "COMPLETED" && !a.hasSignedNote && <Badge className="bg-koinonos-tint-accent">Falta evolución firmada</Badge>}
                    </p>
                  </div>
                  <AppointmentActions
                    id={a.id}
                    status={a.status}
                    modality={a.modality}
                    startsAt={a.startsAt.toISOString()}
                    endsAt={a.endsAt.toISOString()}
                    noShowFrom={a.noShowFrom.toISOString()}
                    now={now.toISOString()}
                  />
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
      <CardDescription>
        Inasistencia: el botón aparece 15 minutos después de la hora de inicio. La sesión se descuenta del plan y el honorario se liquida completo.
      </CardDescription>
    </div>
  );
}
