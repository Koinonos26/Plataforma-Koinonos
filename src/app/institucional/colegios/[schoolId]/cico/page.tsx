import type { Metadata } from "next";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate } from "@/shared/lib/format";
import { education } from "@/config/koinonos.config";
import { listCico } from "@/modules/education/application/school-service";
import { cicoRecommendationLabel, cicoStatusLabel } from "@/modules/education/domain/cico";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { CicoEnrollForm, CicoPointsForm } from "@/modules/education/ui/school-forms";
import { loadSchool } from "../load";
import { SchoolNav } from "../school-nav";

export const metadata: Metadata = { title: "CICO Internalizante" };

const trendText = { SUBE: "al alza", BAJA: "a la baja", ESTABLE: "estable" } as const;

export default async function CicoPage({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/cico`);
  const list = await listCico(ctx, schoolId);
  const active = list.filter((x) => x.status === "ACTIVE");
  const past = list.filter((x) => x.status !== "ACTIVE");

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="/cico" />
      <h1 className="font-display text-3xl font-bold">CICO Internalizante</h1>
      <p className="mt-2 max-w-3xl">
        Apoyo de Tramo 2: un mentor revisa cada día con el estudiante una tarjeta de metas. La sugerencia usa la meta de puntos en
        al menos el {education.cico.successDaysPct} % de los días, revisada a los {education.cico.reviewAfterSchoolDays} días hábiles.
        La decisión la toma el equipo de convivencia.
      </p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          {active.length === 0 && <Card><p>No hay estudiantes en CICO.</p></Card>}
          {active.map((c) => (
            <Card key={c.id}>
              <CardTitle>{c.studentRef} <span className="text-base font-normal">· {c.courseLabel}</span></CardTitle>
              <CardDescription>Mentor: {c.mentorLabel} · desde {fmtDate(c.startedOn)} · meta {c.goalPct} %</CardDescription>
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div><dt className="text-sm">Días registrados</dt><dd className="text-xl font-bold">{c.summary.days}</dd></div>
                <div><dt className="text-sm">Promedio</dt><dd className="text-xl font-bold">{c.summary.avgPct === null ? "—" : `${c.summary.avgPct} %`}</dd></div>
                <div><dt className="text-sm">Días con meta</dt><dd className="text-xl font-bold">{c.summary.meetingPct === null ? "—" : `${c.summary.meetingPct} %`}</dd></div>
                <div><dt className="text-sm">Tendencia</dt><dd className="text-xl font-bold">{c.summary.trend ? trendText[c.summary.trend] : "—"}</dd></div>
              </dl>
              {c.summary.series.length > 0 && (
                <p className="mt-2 text-sm">Últimos días: {c.summary.series.slice(-10).map((d) => `${d.day.slice(5)} ${d.pct} %`).join(" · ")}</p>
              )}
              <p className="mt-2"><Badge>{cicoRecommendationLabel[c.summary.recommendation]}</Badge></p>
              <div className="mt-4"><CicoPointsForm schoolId={schoolId} studentId={c.id} studentRef={c.studentRef} /></div>
              <div className="mt-4 flex flex-wrap gap-2">
                <ActionButton path={`/api/institucional/colegios/${schoolId}/cico/${c.id}/estado`} body={{ status: "FADED" }} label="Retiro gradual" variant="ghost" confirm="¿Iniciar retiro gradual?" />
                <ActionButton path={`/api/institucional/colegios/${schoolId}/cico/${c.id}/estado`} body={{ status: "ESCALATED" }} label="Pasar a Tramo 3" variant="ghost" confirm="¿Registrar paso a Tramo 3?" />
                <ActionButton path={`/api/institucional/colegios/${schoolId}/cico/${c.id}/estado`} body={{ status: "CLOSED" }} label="Cerrar" variant="ghost" confirm="¿Cerrar el registro CICO?" />
              </div>
            </Card>
          ))}
          {past.length > 0 && (
            <Card>
              <CardTitle>Últimos 90 días</CardTitle>
              <ul className="mt-3 space-y-1">
                {past.map((c) => <li key={c.id}>{c.studentRef} · {c.courseLabel} · {cicoStatusLabel[c.status] ?? c.status} {c.closedOn ? `el ${fmtDate(c.closedOn)}` : ""}</li>)}
              </ul>
            </Card>
          )}
        </div>
        <Card>
          <CardTitle>Inscribir estudiante</CardTitle>
          <div className="mt-4"><CicoEnrollForm schoolId={schoolId} /></div>
        </Card>
      </div>
    </div>
  );
}
