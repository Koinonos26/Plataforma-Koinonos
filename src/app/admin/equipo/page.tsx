import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { grantableRoles, listTeam, staffRoleLabel } from "@/modules/identity/application/team-service";
import { isStaffRole } from "@/modules/identity/domain/team";
import { TeamForm } from "@/modules/identity/ui/team-form";

export const metadata: Metadata = { title: "Equipo" };

export default async function EquipoPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/equipo");
  if (!can(s.role, "admin.users")) redirect("/");
  const team = await listTeam({ userId: s.sub, role: s.role });
  const roles = grantableRoles(s.role);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold">Equipo</h1>
        <p className="mt-1 text-sm">
          Alta de profesionales y personal. Cada persona entra por “Equipo” en la página de ingreso con su cuenta de Google y debe configurar
          Google Authenticator la primera vez. {s.role !== "SUPER_ADMIN" && "Los roles de administración y auditoría los otorga la administración general."}
        </p>
      </div>

      <Card>
        <CardTitle>Registrar a una persona</CardTitle>
        <div className="mt-4"><TeamForm roles={roles} /></div>
      </Card>

      <Card>
        <CardTitle>Equipo actual ({team.filter((m) => m.isActive).length} activos)</CardTitle>
        {team.length === 0 ? <CardDescription>Aún no hay personas registradas.</CardDescription> : (
          <ul className="mt-3 divide-y divide-koinonos-border">
            {team.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className={m.isActive ? "" : "opacity-60"}>
                  <p className="font-semibold">{m.displayName} {!m.isActive && <Badge>Desactivado</Badge>}</p>
                  <p className="text-sm">{m.email}</p>
                  <p className="text-sm">{m.roles.map((r) => (isStaffRole(r) ? staffRoleLabel[r] : r)).join(" · ")}</p>
                  {m.profession && (
                    <p className="text-xs">
                      Registro {m.rnpi ?? "sin número"} {m.rnpiVerified ? "(verificado)" : "(sin verificar)"}
                      {m.specialties.length > 0 && ` · ${m.specialties.join(", ")}`}
                      {m.acceptsMinors && " · atiende menores"}{m.canPrescribe && " · receta"}
                    </p>
                  )}
                  <p className="text-xs">
                    {m.hasMfa ? "Segundo factor configurado" : "Falta configurar el segundo factor"}
                    {" · "}{m.lastLoginAt ? `último ingreso ${fmtDateTime(m.lastLoginAt)}` : "nunca ha ingresado"}
                  </p>
                </div>
                {m.userId !== s.sub && (
                  m.isActive
                    ? <ActionButton path={`/api/admin/equipo/${m.userId}`} body={{ active: false }} label="Desactivar" variant="ghost" confirm="¿Desactivar y cerrar sus sesiones?" />
                    : <ActionButton path={`/api/admin/equipo/${m.userId}`} body={{ active: true }} label="Reactivar" variant="ghost" />
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
