import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { portalContext, withP } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { consentStatus } from "@/modules/patient-portal/application/consent-service";
import { bookingOptions, patientAppointments } from "@/modules/scheduling/application/agenda-service";
import { openSmaSessions } from "@/modules/scheduling/application/sma-service";
import { calendarState, calendarTone, kindLabel, modalityLabel, statusLabel } from "@/modules/scheduling/domain/agenda";
import { WeekCalendar, type CalendarEvent } from "@/shared/ui/week-calendar";
import { addDaysKey, isDayKey, mondayKey, santiagoKey } from "@/shared/lib/week";
import { BookingWizard } from "@/modules/scheduling/ui/booking-wizard";
import { PatientAppointmentActions } from "@/modules/scheduling/ui/patient-appointment-actions";
import { ActionButton } from "@/modules/clinical/ui/action-button";

export const metadata: Metadata = { title: "Mi agenda" };

export default async function AgendaPage({ searchParams }: { searchParams: Promise<{ p?: string; semana?: string }> }) {
  const sp = await searchParams;
  const { ctx, patients, patient } = await portalContext(sp.p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  const [appointments, options, consent, smas] = await Promise.all([
    patientAppointments(ctx, patient.id),
    bookingOptions(ctx, patient.id),
    consentStatus(ctx, patient.id),
    openSmaSessions(ctx),
  ]);
  const now = new Date();
  const upcoming = appointments.filter((a) => a.endsAt >= now && ["SCHEDULED", "CONFIRMED", "IN_PROGRESS"].includes(a.status));
  const past = appointments.filter((a) => !upcoming.includes(a)).reverse();
  const smaPlan = options.plans.find((p) => p.credits.some((c) => c.kind === "MEV_GROUP_SMA" && c.left > 0));
  const enrolled = new Set(upcoming.map((a) => a.smaSessionId).filter(Boolean));
  const plain = JSON.parse(JSON.stringify(options)) as Parameters<typeof BookingWizard>[0]["options"];
  // Semana visible: la pedida, o la de la próxima hora reservada, o la actual.
  const week = mondayKey(isDayKey(sp.semana) ? sp.semana : santiagoKey(upcoming[0]?.startsAt ?? now));
  const weekHref = (k: string) => `/portal/agenda?${patient.isSelf ? "" : `p=${patient.id}&`}semana=${k}`;
  const events: CalendarEvent[] = appointments.map((a) => ({
    id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, title: kindLabel[a.serviceKind] ?? "Sesión",
    detail: `${a.practitionerName} · ${modalityLabel[a.modality] ?? ""}`,
    href: upcoming.includes(a) ? `#cita-${a.id}` : undefined,
    tone: calendarTone(a.serviceKind, a.smaSessionId), state: calendarState(a.status),
  }));

  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/agenda" />
      <h1 className="font-display text-3xl font-bold">{patient.isSelf ? "Mi agenda" : `Agenda de ${patient.fullName.split(" ")[0]}`}</h1>

      {!consent.complete && (
        <Alert tone="warning" title="Falta firmar el consentimiento informado">
          Puedes reservar, pero la atención solo comienza con el consentimiento firmado.{" "}
          <Link className="font-semibold underline" href={withP("/portal/consentimiento", patient) as "/portal"}>Firmar ahora</Link>
        </Alert>
      )}

      <WeekCalendar
        weekStart={week}
        events={events}
        now={now}
        prevHref={weekHref(addDaysKey(week, -7))}
        nextHref={weekHref(addDaysKey(week, 7))}
        todayHref={weekHref(mondayKey(santiagoKey(now)))}
        emptyText="No tienes horas esta semana."
      />

      <Card>
        <CardTitle>Próximas horas</CardTitle>
        {upcoming.length === 0 ? <CardDescription>No tienes horas reservadas.</CardDescription> : (
          <ul className="mt-3 divide-y divide-koinonos-border">
            {upcoming.map((a) => (
              <li key={a.id} id={`cita-${a.id}`} className="flex scroll-mt-32 flex-wrap items-start justify-between gap-3 py-3 target:bg-koinonos-tint-secondary/50">
                <div>
                  <p className="font-semibold first-letter:uppercase">{fmtDateTime(a.startsAt)}</p>
                  <p>{kindLabel[a.serviceKind]} · {modalityLabel[a.modality]} · sesión {a.sessionNumber}</p>
                  <p className="text-sm">{a.practitionerName}{a.practitionerRnpi ? ` · RNPI ${a.practitionerRnpi}` : ""}</p>
                </div>
                <PatientAppointmentActions id={a.id} canJoin={a.canJoin} smaSessionId={a.smaSessionId} cancelOutcome={a.cancelOutcome} />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm">La sala de video abre 10 minutos antes de tu hora. Antes de entrar probaremos tu cámara, micrófono y conexión.</p>
      </Card>

      <Card>
        <CardTitle>Reservar una hora</CardTitle>
        <div className="mt-4"><BookingWizard patientId={patient.id} options={plain} /></div>
      </Card>

      {smaPlan && !options.isMinor && (
        <Card>
          <CardTitle>Consultas grupales de estilo de vida (SMA)</CardTitle>
          <CardDescription>60 minutos con tu médico y un grupo de 6 a 8 personas. Tienes un turno individual de 4 minutos y un chat privado con el médico.</CardDescription>
          {smas.length === 0 ? <p className="mt-3">No hay sesiones grupales abiertas por ahora.</p> : (
            <ul className="mt-3 divide-y divide-koinonos-border">
              {smas.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-semibold first-letter:uppercase">{fmtDateTime(s.startsAt)} · {s.topic}</p>
                    <p className="text-sm">{s.practitionerName} · {s.seatsLeft} cupos disponibles</p>
                  </div>
                  {enrolled.has(s.id) ? <Badge>Inscrito</Badge> : s.seatsLeft > 0 ? (
                    <ActionButton path={`/api/agenda/sma/${s.id}`} body={{ patientId: patient.id, planId: smaPlan.planId }} label="Inscribirme" confirm="¿Usar una sesión grupal de tu plan?" />
                  ) : <Badge>Completa</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {past.length > 0 && (
        <Card>
          <CardTitle>Historial</CardTitle>
          <ul className="mt-3 space-y-1">
            {past.slice(0, 20).map((a) => (
              <li key={a.id} className="text-sm"><span className="font-semibold">{fmtDateTime(a.startsAt)}</span> · {kindLabel[a.serviceKind]} · {statusLabel[a.status]}</li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
