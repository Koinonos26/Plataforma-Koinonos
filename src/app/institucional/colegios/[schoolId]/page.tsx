import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDate, fmtDateTime } from "@/shared/lib/format";
import { schoolOverview } from "@/modules/education/application/school-service";
import { protocolName, protocolStatusLabel, stepNames } from "@/modules/education/domain/protocols";
import { alertLabel } from "@/modules/education/domain/screening";
import { cicoRecommendationLabel } from "@/modules/education/domain/cico";
import { segmentLabel } from "@/modules/education/domain/school";
import { IssueReferralButton } from "@/modules/education/ui/school-forms";
import { myOrgLinks, schoolStatusView } from "@/modules/institutions/application/institution-service";
import { InstitutionStatusCard } from "@/modules/institutions/ui/institution-status-card";
import { CopyLink } from "@/modules/institutions/ui/copy-link";
import { loadSchool } from "./load";
import { SchoolNav } from "./school-nav";

export const metadata: Metadata = { title: "Colegio" };

const referralStatus: Record<string, string> = { ISSUED: "Emitido", REDEEMED: "Usado en el triaje", EXPIRED: "Vencido" };
const alertTone = { ALTA: "bg-[#fdecea] text-light-red", MEDIA: "bg-koinonos-tint-accent text-light-yellow", SIN_ALERTA: "" } as const;

export default async function SchoolPage({ params }: { params: Promise<{ schoolId: string }> }) {
  const { schoolId } = await params;
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}`);
  const o = await schoolOverview(ctx, schoolId);
  const urgent = o.cases.filter((c) => c.status === "OVERDUE" || (c.next && dueSoon(c.next.dueAt)));
  const cicoActive = o.cico.filter((c) => c.status === "ACTIVE");
  const link = (await myOrgLinks(ctx)).find((l) => l.kind === "SCHOOL" && l.name === school.name);
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const statusRows = await schoolStatusView(ctx, schoolId);

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="" />
      <h1 className="font-display text-3xl font-bold">{school.name}</h1>
      <p className="mt-1">RBD {school.rbd} · {segmentLabel[school.segment]} · {school.student_count.toLocaleString("es-CL")} estudiantes{school.sep_funded ? " · SEP" : ""}</p>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Protocolos abiertos {o.cases.length > 0 && <Badge>{o.cases.length}</Badge>}</CardTitle>
          <CardDescription>Plazos de 24 h, 48 h y 10 días desde la apertura.</CardDescription>
          {o.cases.length === 0 ? <p className="mt-3">No hay casos abiertos.</p> : (
            <ul className="mt-3 space-y-2">
              {o.cases.slice(0, 6).map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/institucional/colegios/${schoolId}/protocolos/${c.id}`} className="font-semibold underline-offset-4 hover:underline">
                    {protocolName[c.protocol]} · {c.studentRef}
                  </Link>
                  <span className={`text-sm ${c.status === "OVERDUE" ? "font-semibold text-light-red" : ""}`}>
                    {c.status === "OVERDUE" ? protocolStatusLabel.OVERDUE : c.next ? `${stepNames[c.next.step - 1]}: ${fmtDateTime(c.next.dueAt)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {urgent.length > 0 && <p className="mt-3 font-semibold text-light-red" role="status">{urgent.length} caso(s) vencidos o por vencer en menos de 12 horas.</p>}
          <p className="mt-4"><Link href={`/institucional/colegios/${schoolId}/protocolos`} className="font-semibold underline">Gestionar protocolos</Link></p>
        </Card>

        <Card>
          <CardTitle>Tamizaje Dual-Factor</CardTitle>
          {!o.latestScreening ? <CardDescription>Aún no hay resultados cargados.</CardDescription> : (
            <>
              <CardDescription>Año {o.latestScreening.year}, corte {o.latestScreening.cut}. Solo grupos de 5 o más estudiantes.</CardDescription>
              <ul className="mt-3 space-y-2">
                {o.latestScreening.cycles.map((c) => (
                  <li key={c.cycle} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{c.label} · {c.respondents} estudiantes</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-sm font-semibold ${alertTone[c.alert]}`}>{alertLabel[c.alert]}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="mt-4"><Link href={`/institucional/colegios/${schoolId}/tamizaje`} className="font-semibold underline">Ver detalle por curso</Link></p>
        </Card>

        <Card>
          <CardTitle>CICO Internalizante {cicoActive.length > 0 && <Badge>{cicoActive.length}</Badge>}</CardTitle>
          {cicoActive.length === 0 ? <CardDescription>No hay estudiantes en CICO.</CardDescription> : (
            <ul className="mt-3 space-y-2">
              {cicoActive.slice(0, 6).map((c) => (
                <li key={c.id} className="flex flex-wrap justify-between gap-2">
                  <span>{c.studentRef} · {c.courseLabel}</span>
                  <span className="text-sm">{c.summary.avgPct === null ? "Sin registros" : `${c.summary.avgPct} % promedio`} · {cicoRecommendationLabel[c.summary.recommendation]}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4"><Link href={`/institucional/colegios/${schoolId}/cico`} className="font-semibold underline">Registrar y revisar CICO</Link></p>
        </Card>

        <Card>
          <CardTitle>Derivación Fast-Track Tramo 3</CardTitle>
          <CardDescription>La familia usa el código en el triaje y recibe evaluación prioritaria. El colegio solo ve si se usó.</CardDescription>
          <div className="mt-3"><IssueReferralButton schoolId={schoolId} /></div>
          {o.referrals.length > 0 && (
            <ul className="mt-4 space-y-1 text-sm">
              {o.referrals.slice(0, 8).map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2">
                  <span className="font-mono">{r.referralCode}</span>
                  <span>{referralStatus[r.status] ?? r.status} · emitido {fmtDate(r.issuedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <InstitutionStatusCard className="mt-6" title="Estudiantes derivados: estado de atención" audience="colegio" rows={statusRows} />
      {link && (
        <Card className="mt-6">
          <CardTitle>Enlace de convenio del colegio</CardTitle>
          <CardDescription>
            Para comunicaciones a apoderados: lleva al tamizaje de Koinonos con el colegio ya marcado. El colegio no sabe quién lo usa.
            Para un caso con protocolo abierto, usa mejor un código Fast-Track: da prioridad en la evaluación.
          </CardDescription>
          <div className="mt-3"><CopyLink url={`${base}/c/${link.access_slug}`} /></div>
        </Card>
      )}
    </div>
  );
}

function dueSoon(at: Date): boolean {
  return at.getTime() - Date.now() < 12 * 3_600_000;
}
