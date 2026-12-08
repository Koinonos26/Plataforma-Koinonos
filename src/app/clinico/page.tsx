import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { dayKey, fmtDay, fmtTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { listOpenAlerts } from "@/modules/clinical/application/chart-service";
import { practitionerAgenda } from "@/modules/scheduling/application/agenda-service";
import { calendarState, calendarTone, kindLabel, modalityLabel, statusLabel } from "@/modules/scheduling/domain/agenda";
import { WeekCalendar, type CalendarEvent } from "@/shared/ui/week-calendar";
import { addDaysKey, isDayKey, mondayKey, santiagoKey, santiagoMidnight } from "@/shared/lib/week";
import { AppointmentActions } from "@/modules/scheduling/ui/appointment-actions";

export const metadata: Metadata = { title: "Agenda" };

export default async function ClinicoHome({ searchParams }: { searchParams: Promise<{ desde?: string; semana?: string }> }) {
  const { ctx, name } = await clinicianContext();
  const sp = await searchParams;
  const now = new Date();
  const asked = isDayKey(sp.semana) ? sp.semana : isDayKey(sp.desde) ? sp.desde : santiagoKey(now);
  const week = mondayKey(asked);
  const start = santiagoMidnight(week);
  const end = santiagoMidnight(addDaysKey(week, 7));
  const [agenda, alerts] = await Promise.all([practitionerAgenda(ctx, start, end), listOpenAlerts(ctx)]);
  const red = alerts.filter((a) => a.status === "OPEN");

  const days = new Map<string, typeof agenda.items>();
  for (const it of agenda.items) {
    const k = dayKey(it.startsAt);
    days.set(k, [...(days.get(k) ?? []), it]);
  }
  const events: CalendarEvent[] = [
    ...agenda.items.map((a) => ({
      id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, title: a.patientName,
      detail: `${kindLabel[a.serviceKind] ?? "Atención"} · ${modalityLabel[a.modality] ?? ""}`,
      href: `#cita-${a.id}`, tone: calendarTone(a.serviceKind, a.smaSessionId), state: calendarState(a.status),
    })),
    ...agenda.sma.map((m) => ({
      id: m.id, startsAt: m.startsAt, endsAt: new Date(m.startsAt.getTime() + m.durationMin * 60_000), title: m.topic ?? "Consulta grupal",
      detail: `Grupal · ${m.seatsTaken}/${m.maxPatients} inscritos`, href: `/clinico/sma/${m.id}`, tone: "group" as const, state: m.closedAt ? "done" as const : "open" as const,
    })),
  ];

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

      <WeekCalendar
        weekStart={week}
        events={events}
        now={now}
        prevHref={`/clinico?semana=${addDaysKey(week, -7)}`}
        nextHref={`/clinico?semana=${addDaysKey(week, 7)}`}
        todayHref="/clinico"
        emptyText="No tienes atenciones esta semana."
      />
      {days.size > 0 && <h2 className="font-display text-2xl font-semibold">Detalle de la semana</h2>}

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
            <CardTitle className="first-letter:uppercase">{fmtDay(items[0]!.startsAt)}</CardTitle>
            <ul className="mt-3 divide-y divide-koinonos-border">
              {items.map((a) => (
                <li key={a.id} id={`cita-${a.id}`} className="flex scroll-mt-32 flex-wrap items-start justify-between gap-3 py-3 target:bg-koinonos-tint-secondary/50">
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
