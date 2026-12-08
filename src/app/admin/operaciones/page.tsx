import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { opsOverview } from "@/modules/operations/application/ops-service";

export const metadata: Metadata = { title: "Operaciones" };

const statusText: Record<string, string> = {
  PENDING: "Pendientes", RETRY: "En reintento", SENT: "Enviados", FALLBACK_SENT: "Enviados por correo (respaldo)", FAILED: "Fallidos",
};

export default async function OperacionesPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/operaciones");
  if (!can(s.role, "admin.users")) redirect("/");
  const o = await opsOverview({ userId: s.sub, role: s.role });
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Operaciones</h1>

      <Card>
        <CardTitle>Avisos a pacientes · últimos 7 días</CardTitle>
        <CardDescription>WhatsApp (plantillas UTILITY) con hasta 2 reintentos y respaldo automático por correo.</CardDescription>
        {o.outbox7d.length === 0 ? <p className="mt-3">Sin avisos en la semana.</p> : (
          <dl className="mt-4 grid gap-3 sm:grid-cols-3">
            {o.outbox7d.map((x) => (
              <div key={x.status} className="rounded-[0.625rem] border border-koinonos-border p-3">
                <dt className="text-sm">{statusText[x.status] ?? x.status}</dt>
                <dd className="font-display text-2xl font-bold">{x.n.toLocaleString("es-CL")}</dd>
              </div>
            ))}
          </dl>
        )}
      </Card>

      <Card>
        <CardTitle>Incidencias abiertas {o.open.length > 0 && <Badge>{o.open.length}</Badge>}</CardTitle>
        {o.open.length === 0 ? <CardDescription>No hay incidencias abiertas.</CardDescription> : (
          <ul className="mt-3 space-y-3">
            {o.open.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-koinonos-border pb-3">
                <div>
                  <p className="font-semibold">{i.label}</p>
                  <p className="text-sm">{i.detail}</p>
                  <p className="text-xs">{fmtDateTime(i.createdAt)}{i.refId ? ` · ref. ${i.refId.slice(0, 8)}` : ""}</p>
                </div>
                <ActionButton path={`/api/admin/incidencias/${i.id}`} label="Marcar resuelta" variant="ghost" />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
