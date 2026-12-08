import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { screeningCuts, screeningReport } from "@/modules/education/application/school-service";
import { alertLabel } from "@/modules/education/domain/screening";
import { ScreeningEntryForm } from "@/modules/education/ui/school-forms";
import { loadSchool } from "../load";
import { SchoolNav } from "../school-nav";

export const metadata: Metadata = { title: "Tamizaje Dual-Factor" };

const alertTone = { ALTA: "font-semibold text-light-red", MEDIA: "font-semibold text-light-yellow", SIN_ALERTA: "" } as const;

export default async function TamizajePage({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<{ anio?: string; corte?: string }> }) {
  const { schoolId } = await params;
  const sp = await searchParams;
  const { ctx, school, isStaff } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/tamizaje`);
  const cuts = await screeningCuts(ctx, schoolId);
  const sel = cuts.find((c) => String(c.year) === sp.anio && String(c.cut) === sp.corte) ?? cuts[0];
  const report = sel ? await screeningReport(ctx, schoolId, sel.year, sel.cut) : null;

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="/tamizaje" />
      <h1 className="font-display text-3xl font-bold">Tamizaje universal Dual-Factor</h1>
      <p className="mt-2 max-w-3xl">
        Cruza bienestar y síntomas en cuatro grupos. Es un tamizaje, no un diagnóstico: orienta apoyos de Tramo 2 y 3. Por
        privacidad, un curso con menos de 5 respuestas se suma al resto de su ciclo, y un grupo que sigue bajo 5 no se muestra.
      </p>
      {cuts.length > 1 && (
        <nav aria-label="Cortes" className="mt-4 flex flex-wrap gap-2">
          {cuts.map((c) => (
            <Link key={`${c.year}-${c.cut}`} href={`?anio=${c.year}&corte=${c.cut}`} aria-current={c === sel ? "page" : undefined}
              className="rounded-full border border-koinonos-border px-3 py-1 aria-[current=page]:bg-koinonos-tint-secondary">{c.year} · corte {c.cut}</Link>
          ))}
        </nav>
      )}
      <Card className="mt-6">
        <CardTitle>{report ? `Resultados ${report.year}, corte ${report.cut}` : "Sin resultados"}</CardTitle>
        {report && report.groups.length === 0 && <CardDescription>Ningún grupo alcanza 5 respuestas.</CardDescription>}
        {report && report.groups.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Porcentaje de estudiantes por grupo del tamizaje, por curso</caption>
              <thead><tr className="border-b border-koinonos-border">
                <th scope="col" className="py-2 pr-3">Curso o grupo</th><th scope="col" className="py-2 pr-3">n</th>
                <th scope="col" className="py-2 pr-3">Salud mental completa</th><th scope="col" className="py-2 pr-3">Vulnerables</th>
                <th scope="col" className="py-2 pr-3">Sintomáticos satisfechos</th><th scope="col" className="py-2 pr-3">Complicados</th>
                <th scope="col" className="py-2 pr-3">Internalizante</th><th scope="col" className="py-2">Alerta</th>
              </tr></thead>
              <tbody>
                {report.groups.map((g) => (
                  <tr key={g.groupLabel} className="border-b border-koinonos-border">
                    <th scope="row" className="py-2 pr-3 font-normal">{g.groupLabel}{g.mergedCourses > 1 ? ` (${g.mergedCourses} cursos)` : ""}</th>
                    <td className="py-2 pr-3">{g.respondents}</td>
                    <td className="py-2 pr-3">{g.completeMentalHealthPct} %</td><td className="py-2 pr-3">{g.vulnerablePct} %</td>
                    <td className="py-2 pr-3">{g.symptomaticButContentPct} %</td><td className="py-2 pr-3">{g.troubledPct} %</td>
                    <td className="py-2 pr-3">{g.internalizingPct} %</td>
                    <td className={`py-2 ${alertTone[g.alert]}`}>{alertLabel[g.alert]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {isStaff && (
        <Card className="mt-6">
          <CardTitle>Cargar resultados (equipo Koinonos)</CardTitle>
          <CardDescription>Si el curso ya existe en el corte, se reemplaza.</CardDescription>
          <div className="mt-4"><ScreeningEntryForm schoolId={schoolId} defaultYear={new Date().getFullYear()} /></div>
        </Card>
      )}
    </div>
  );
}
