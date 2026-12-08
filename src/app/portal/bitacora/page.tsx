import type { Metadata } from "next";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { HabitForm } from "@/modules/patient-portal/ui/habit-form";
import { recentHabits } from "@/modules/patient-portal/application/patient-service";
import { todayInChile } from "@/modules/patient-portal/domain/habits";

export const metadata: Metadata = { title: "Bitácora de hábitos" };

const yes = (v: boolean | null) => (v === null ? "—" : v ? "Sí" : "No");

export default async function BitacoraPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const { ctx, patients, patient } = await portalContext((await searchParams).p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  const { days, summary } = await recentHabits(ctx, patient.id);
  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/bitacora" />
      <h1 className="font-display text-3xl font-bold">Bitácora de hábitos</h1>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Registro de hoy</CardTitle>
          <CardDescription>Responde lo que recuerdes; puedes dejar campos en blanco.</CardDescription>
          <div className="mt-5"><HabitForm patientId={patient.id} today={todayInChile()} /></div>
        </Card>
        <Card>
          <CardTitle>Últimos 14 días</CardTitle>
          <dl className="mt-4 grid grid-cols-2 gap-3">
            <div><dt className="text-sm">Sueño promedio</dt><dd className="font-display text-2xl font-bold">{summary.avgSleepHours?.toLocaleString("es-CL") ?? "—"} h</dd></div>
            <div><dt className="text-sm">Días con luz solar AM</dt><dd className="font-display text-2xl font-bold">{summary.sunlightDays}</dd></div>
            <div><dt className="text-sm">Días sin pantallas al dormir</dt><dd className="font-display text-2xl font-bold">{summary.screensCutoffDays}</dd></div>
            <div><dt className="text-sm">Minutos de movimiento</dt><dd className="font-display text-2xl font-bold">{summary.totalMovementMinutes}</dd></div>
          </dl>
          {days.length > 0 && (
            <table className="mt-6 w-full text-left text-sm">
              <caption className="sr-only">Registros recientes</caption>
              <thead><tr><th scope="col">Día</th><th scope="col">Sueño</th><th scope="col">Sol</th><th scope="col">Pantallas</th><th scope="col">Verd.</th><th scope="col">Leg.</th><th scope="col">Mov.</th></tr></thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.logDate} className="border-t border-koinonos-border">
                    <th scope="row" className="py-1 font-normal">{d.logDate.slice(8, 10)}/{d.logDate.slice(5, 7)}</th>
                    <td>{d.sleepHours ?? "—"}</td><td>{yes(d.morningSunlight)}</td><td>{yes(d.screensCutoff)}</td>
                    <td>{d.vegetableServings ?? "—"}</td><td>{d.legumeServings ?? "—"}</td><td>{d.movementMinutes ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
