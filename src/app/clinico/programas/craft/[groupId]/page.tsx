import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { craftGroupDetail, enabledPrograms, ProgramError } from "@/modules/ola1/application/programs-service";
import { craftPriceLabel, craftRelationLabel } from "@/modules/ola1/domain/programs";
import { clp } from "@/shared/lib/format";
import { CraftEnrollForm, CraftEnrollmentForm, CraftS6LinkForm, CraftSessionForm } from "@/modules/ola1/ui/program-forms";

export const metadata: Metadata = { title: "Grupo CRAFT" };

export default async function CraftGroupPage({ params }: { params: Promise<{ groupId: string }> }) {
  const { ctx } = await clinicianContext("clinical.record.read");
  if (!(await enabledPrograms()).craft) return <Alert tone="info">CRAFT aún no está habilitado.</Alert>;
  const { groupId } = await params;
  const d = await craftGroupDetail(ctx, groupId).catch((e) => { if (e instanceof ProgramError) notFound(); throw e; });
  const active = d.enrollments.filter((e) => e.status === "ACTIVE");
  const held = d.summary?.sessions_held ?? 0;
  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/clinico/programas">← Programas</Link></p>
      <h1 className="font-display text-3xl font-bold">{d.group.title}</h1>
      <p>{d.group.sessionsPlanned} sesiones grupales de {d.group.sessionMinutes} minutos · cupo {d.group.capacity}</p>
      {d.group.status !== "CLOSED" && (
        <Card>
          <CardTitle>Inscribir a un familiar</CardTitle>
          <CardDescription>La inscripción crea el plan de cobro de la familia (2 cuotas). Cada cuota pagada emite su boleta exenta y se liquida con tu tramo de la Escalera de Mérito.</CardDescription>
          <div className="mt-4">
            {d.carePatients.length === 0
              ? <Alert tone="info">No tienes pacientes en tu cartera para inscribir. Las familias también pueden inscribirse desde su portal.</Alert>
              : <CraftEnrollForm groupId={d.group.id} patients={d.carePatients} s6Patients={d.s6Patients} />}
          </div>
        </Card>
      )}
      {d.summary && (
        <Card>
          <CardTitle>Indicadores</CardTitle>
          <dl className="mt-3 grid gap-3 sm:grid-cols-4">
            <div><dt className="text-sm">Participantes</dt><dd className="text-2xl font-bold">{d.summary.enrolled}</dd></div>
            <div><dt className="text-sm">Sesiones realizadas</dt><dd className="text-2xl font-bold">{held} / {d.group.sessionsPlanned}</dd></div>
            <div><dt className="text-sm">Asistencia</dt><dd className="text-2xl font-bold">{d.summary.attendance_pct ?? "—"}%</dd></div>
            <div><dt className="text-sm">Seres queridos en tratamiento</dt><dd className="text-2xl font-bold">{d.summary.engaged} ({d.summary.engagement_pct ?? "0"}%)</dd></div>
          </dl>
        </Card>
      )}
      {d.enrollments.length === 0 ? (
        <Alert tone="info">Este grupo aún no tiene participantes. Inscríbelos arriba, o las familias pueden hacerlo desde su portal (sección Familias).</Alert>
      ) : (
        <>
          <Card>
            <CardTitle>Registrar sesión</CardTitle>
            <div className="mt-4"><CraftSessionForm groupId={d.group.id} sessions={d.group.sessionsPlanned} nextSession={held + 1} participants={active.map((e) => ({ id: e.id, name: e.name }))} /></div>
          </Card>
          <Card>
            <CardTitle>Participantes</CardTitle>
            <CardDescription>Asistencia por sesión y fecha en que el ser querido inició tratamiento (resultado principal de CRAFT).</CardDescription>
            <ul className="mt-4 divide-y divide-koinonos-border">
              {d.enrollments.map((e) => (
                <li key={e.id} className="space-y-2 py-3">
                  <p><strong>{e.name}</strong> · {craftRelationLabel[e.relation as keyof typeof craftRelationLabel]} · asistió a {e.attendance.filter((a) => a.present).length} de {e.attendance.length} sesiones{e.referralSource === "TRIAJE_S6" ? " · derivado desde triaje S6" : ""}</p>
                  {e.priceCode && (
                    <p className="text-sm">{craftPriceLabel[e.priceCode]}: {clp(e.priceTotal ?? 0)} · cuotas pagadas {e.paidInstallments} de {e.installments} ({clp(e.paidClp)})</p>
                  )}
                  <CraftS6LinkForm enrollmentId={e.id} linked={e.hasS6Link} s6Patients={d.s6Patients.filter((p) => p.id !== e.patientId)} locked={e.paidInstallments > 0 || e.status !== "ACTIVE"} />
                  <CraftEnrollmentForm enrollmentId={e.id} status={e.status} engagedOn={e.engagedOn} />
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
