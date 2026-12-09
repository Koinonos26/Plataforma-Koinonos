import type { Metadata } from "next";
import type { Route } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { Alert } from "@/shared/ui/alert";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { alertLabel } from "@/modules/education/domain/screening";
import { bagKindLabel } from "@/modules/pastoral-pae/domain/bags";
import { myNetworks, networkSchools, networkWorkers } from "@/modules/institutions/application/network-service";

export const metadata: Metadata = { title: "Panel de la institución" };

const alertTone = { ALTA: "bg-[#fdecea] text-light-red", MEDIA: "bg-koinonos-tint-accent text-light-yellow", SIN_ALERTA: "" } as const;
const campaignStatus = { ABIERTA: "Abierta", CERRADA: "Cerrada", PROGRAMADA: "Programada" } as const;

/** Panel dual del sostenedor: estudiantes (por colegio, agregados) y trabajadores. */
export default async function NetworkPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const s = await getSession();
  if (!s) redirect(`/ingresar?next=${encodeURIComponent(`/institucional/red/${orgId}`)}`);
  const ctx = { userId: s.sub, role: s.role };
  const network = (await myNetworks(ctx)).find((n) => n.id === orgId);
  if (!network) notFound();
  const [schools, workers] = await Promise.all([networkSchools(ctx, orgId), networkWorkers(ctx, orgId)]);
  const students = schools.reduce((a, x) => a + x.studentCount, 0);
  const overdue = schools.reduce((a, x) => a + x.protocolsOverdue, 0);
  const redeemed = schools.reduce((a, x) => a + x.referralsRedeemed, 0);
  const lastClosed = workers.campaigns.find((c) => c.status === "CERRADA");
  const creditsLeft = workers.bags.reduce((a, b) => a + b.creditsLeft, 0);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold">{network.name}</h1>
        <p className="mt-1">Panel de la institución: estudiantes de sus colegios y trabajadores, en un solo lugar.</p>
      </header>
      <Alert tone="info">
        Este panel muestra solo cifras agregadas. El tamizaje se informa por colegio cuando responden 5 o más estudiantes,
        y no aparece ningún estudiante, trabajador ni contenido clínico.
      </Alert>

      <section aria-labelledby="h-estudiantes" className="space-y-4">
        <h2 id="h-estudiantes" className="font-display text-2xl font-bold">Estudiantes</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Card><CardDescription>Colegios</CardDescription><p className="mt-1 text-3xl font-bold">{schools.length}</p><p className="text-sm">{students.toLocaleString("es-CL")} estudiantes</p></Card>
          <Card><CardDescription>Protocolos vencidos</CardDescription><p className="mt-1 text-3xl font-bold">{overdue}</p><p className="text-sm">con un plazo sin cumplir</p></Card>
          <Card><CardDescription>Derivaciones Fast-Track usadas</CardDescription><p className="mt-1 text-3xl font-bold">{redeemed}</p><p className="text-sm">este año</p></Card>
        </div>
        <Card>
          <CardTitle>Por colegio</CardTitle>
          <CardDescription>Último corte de tamizaje Dual-Factor, protocolos en curso, estudiantes en CICO y códigos Fast-Track de este año.</CardDescription>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-koinonos-border">
                  <th className="py-2 pr-3">Colegio</th><th className="py-2 pr-3">Tamizaje</th><th className="py-2 pr-3">Protocolos</th>
                  <th className="py-2 pr-3">CICO</th><th className="py-2">Fast-Track</th>
                </tr>
              </thead>
              <tbody>
                {schools.map((x) => (
                  <tr key={x.schoolId} className="border-b border-koinonos-border align-top">
                    <td className="py-2 pr-3"><span className="font-semibold">{x.name}</span><br /><span className="text-koinonos-ink-soft">RBD {x.rbd} · {x.studentCount} estudiantes{x.sepFunded ? " · SEP" : ""}</span></td>
                    <td className="py-2 pr-3">
                      {x.screening ? (
                        <>
                          <span className={`rounded px-2 py-0.5 font-semibold ${alertTone[x.screening.alert]}`}>{alertLabel[x.screening.alert]}</span>
                          <br /><span className="text-koinonos-ink-soft">{x.screening.year}, corte {x.screening.cut} · {x.screening.respondents} respuestas · {x.screening.troubledPct} % en riesgo</span>
                        </>
                      ) : x.screeningHidden ? "Menos de 5 respuestas: no se informa" : "Sin tamizaje"}
                    </td>
                    <td className="py-2 pr-3">{x.protocolsOpen} en curso{x.protocolsOverdue > 0 && <> · <Badge>{x.protocolsOverdue} vencido{x.protocolsOverdue > 1 ? "s" : ""}</Badge></>}</td>
                    <td className="py-2 pr-3">{x.cicoActive}</td>
                    <td className="py-2">{x.referralsRedeemed} de {x.referralsIssued} usados</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </section>

      <section aria-labelledby="h-trabajadores" className="space-y-4">
        <h2 id="h-trabajadores" className="font-display text-2xl font-bold">Trabajadores</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardDescription>Última encuesta IDOK-42 cerrada</CardDescription>
            {lastClosed ? (
              <p className="mt-1"><Link className="font-semibold underline" href={`/institucional/organizaciones/campanas/${lastClosed.id}` as Route}>{lastClosed.title}</Link><br /><span className="text-sm">{lastClosed.responses} respuestas</span></p>
            ) : <p className="mt-1">Aún no hay encuestas cerradas.</p>}
          </Card>
          <Card><CardDescription>Créditos de atención disponibles</CardDescription><p className="mt-1 text-3xl font-bold">{creditsLeft}</p><p className="text-sm">en {workers.bags.length} bolsa{workers.bags.length === 1 ? "" : "s"}</p></Card>
          <Card><CardDescription>Crisis y duelo</CardDescription><p className="mt-1 text-3xl font-bold">{workers.crisisThisYear}</p><p className="text-sm">activaciones este año{workers.crisisOpen > 0 ? ` · ${workers.crisisOpen} en curso` : ""}</p></Card>
        </div>
        <Card>
          <CardTitle>Encuestas y bolsas</CardTitle>
          {workers.campaigns.length === 0 && workers.bags.length === 0 ? <p className="mt-3">Sin encuestas ni bolsas.</p> : (
            <ul className="mt-3 divide-y divide-koinonos-border">
              {workers.campaigns.map((c) => (
                <li key={c.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <Link className="font-semibold underline" href={`/institucional/organizaciones/campanas/${c.id}` as Route}>{c.title}</Link>
                  <span className="text-sm">{c.responses} respuestas · <Badge>{campaignStatus[c.status]}</Badge></span>
                </li>
              ))}
              {workers.bags.map((b) => (
                <li key={b.publicNumber} className="flex flex-wrap justify-between gap-2 py-2">
                  <Link className="font-semibold underline" href={`/institucional/organizaciones/bolsas/${b.publicNumber}` as Route}>Bolsa N° {b.publicNumber} ({bagKindLabel[b.kind]})</Link>
                  <span className="text-sm">{b.creditsUsed} de {b.creditsTotal} créditos usados</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 text-sm">
            {workers.statusShared > 0 ? `${workers.statusShared} trabajador${workers.statusShared === 1 ? " autorizó" : "es autorizaron"} informar su estado de atención. ` : ""}
            <Link className="font-semibold underline" href="/institucional/organizaciones">Ver detalle de trabajadores, programas y estados autorizados →</Link>
          </p>
        </Card>
      </section>
    </div>
  );
}
