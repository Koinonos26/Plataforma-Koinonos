import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate, fmtDateTime } from "@/shared/lib/format";
import { listSepFolders, listTrainings } from "@/modules/education/application/school-service";
import { monthLabel } from "@/modules/education/domain/sep";
import { GenerateSepButton, TrainingForm } from "@/modules/education/ui/school-forms";
import { loadSchool } from "../load";
import { SchoolNav } from "../school-nav";

export const metadata: Metadata = { title: "Carpeta SEP" };

export default async function SepPage({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/sep`);
  const [folders, trainings] = await Promise.all([listSepFolders(ctx, schoolId), listTrainings(ctx, schoolId)]);
  const current = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" }).slice(0, 7);

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="/sep" />
      <h1 className="font-display text-3xl font-bold">Carpeta mensual de verificación PME/SEP</h1>
      <p className="mt-2 max-w-3xl">
        Reúne tamizajes, capacitaciones, cumplimiento de plazos de los protocolos, CICO y derivaciones del mes, sin datos de
        estudiantes. Cada carpeta lleva su huella SHA-256. Se genera sola el día 1 para el mes anterior.
      </p>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Carpetas</CardTitle>
          <div className="mt-3"><GenerateSepButton schoolId={schoolId} month={current} label={`Generar ${monthLabel(current)} (parcial)`} /></div>
          {folders.length === 0 ? <p className="mt-3">Aún no hay carpetas.</p> : (
            <ul className="mt-4 divide-y divide-koinonos-border">
              {folders.map((f) => {
                const ym = f.month.toISOString().slice(0, 7);
                return (
                  <li key={f.id} className="py-2">
                    <Link href={`/institucional/colegios/${schoolId}/sep/${ym}`} className="font-semibold underline-offset-4 hover:underline">{monthLabel(ym)}</Link>
                    <span className="block text-sm">Generada {fmtDateTime(f.generatedAt)} · SHA-256 {f.sha256?.slice(0, 12)}…</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card>
          <CardTitle>Capacitaciones</CardTitle>
          <CardDescription>Cada registro entra en la carpeta del mes en que se realizó.</CardDescription>
          <div className="mt-4"><TrainingForm schoolId={schoolId} /></div>
          {trainings.length > 0 && (
            <ul className="mt-4 space-y-1 text-sm">
              {trainings.map((t) => <li key={t.id}>{fmtDate(t.heldAt)} · {t.title} · {t.attendees} asistentes</li>)}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
