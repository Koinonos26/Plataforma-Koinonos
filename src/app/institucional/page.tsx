import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { mySchools } from "@/modules/education/application/school-service";
import { segmentLabel } from "@/modules/education/domain/school";
import { myOrgLinks } from "@/modules/institutions/application/institution-service";
import { orgKindLabel, type OrgKind } from "@/modules/institutions/domain/origins";
import { CopyLink } from "@/modules/institutions/ui/copy-link";
import { myNetworks } from "@/modules/institutions/application/network-service";

export const metadata: Metadata = { title: "Portal institucional" };

export default async function InstitucionalPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/institucional");
  const ctx = { userId: s.sub, role: s.role };
  const schools = can(s.role, "school.dashboard") ? await mySchools(ctx) : [];
  if (s.role === "SCHOOL_COORD" && schools.length === 1) redirect(`/institucional/colegios/${schools[0]!.id}`);
  const orgs = can(s.role, "org.idok.dashboard");
  const [links, networks] = await Promise.all([myOrgLinks(ctx), myNetworks(ctx)]);
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Portal institucional</h1>
      {networks.length > 0 && (
        <Card>
          <CardTitle>Panel de la institución</CardTitle>
          <CardDescription>Estudiantes de sus colegios y trabajadores de la institución, en un solo panel con cifras agregadas.</CardDescription>
          <ul className="mt-4 divide-y divide-koinonos-border">
            {networks.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <Link href={`/institucional/red/${n.id}` as Route} className="font-semibold underline-offset-4 hover:underline">{n.name}</Link>
                <span className="text-sm">{n.schools} colegio{n.schools === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {can(s.role, "school.dashboard") && (
        <Card>
          <CardTitle>Colegios</CardTitle>
          <CardDescription>Tamizaje agregado, CICO, protocolos y carpeta SEP. Este portal no da acceso a fichas clínicas.</CardDescription>
          {schools.length === 0 ? <p className="mt-3">No tienes colegios asignados.</p> : (
            <ul className="mt-4 divide-y divide-koinonos-border">
              {schools.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <Link href={`/institucional/colegios/${c.id}`} className="font-semibold underline-offset-4 hover:underline">{c.name}</Link>
                  <span className="flex flex-wrap gap-2 text-sm">
                    <span>RBD {c.rbd}</span>
                    <Badge>{segmentLabel[c.segment]}</Badge>
                    {c.sep_funded && <Badge>SEP</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {orgs && (
        <Card>
          <CardTitle>Organizaciones</CardTitle>
          <CardDescription>Encuestas IDOK-42 y bolsas de atención.</CardDescription>
          <p className="mt-3"><Link href="/institucional/organizaciones" className="font-semibold underline">Ver organizaciones</Link></p>
        </Card>
      )}
      {links.length > 0 && (
        <Card>
          <CardTitle>Enlaces de convenio</CardTitle>
          <CardDescription>
            Compártelos con estudiantes, familias o trabajadores. Llevan al tamizaje de Koinonos con el convenio ya marcado.
            La institución no sabe quién los usa ni ve respuestas.
          </CardDescription>
          <ul className="mt-4 divide-y divide-koinonos-border">
            {links.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  <span className="font-semibold">{l.name}</span>{" "}
                  <Badge>{orgKindLabel[l.kind as OrgKind] ?? l.kind}</Badge>
                </span>
                <CopyLink url={`${base}/c/${l.access_slug}`} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
