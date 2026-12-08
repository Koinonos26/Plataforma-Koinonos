import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { verifyChain } from "@/modules/audit/application/packages";
import { AUDIT_PACKAGES, type AuditPackage } from "@/modules/audit/domain/packages";

export const metadata: Metadata = { title: "Auditoría" };

const today = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const yearAgo = () => new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10);

export default async function AuditoriaPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/auditoria");
  if (!can(s.role, "audit.read")) redirect("/admin");
  const v = await verifyChain({ userId: s.sub, role: s.role });

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Centro de auditoría</h1>

      <Card>
        <CardTitle>Bitácora WORM</CardTitle>
        <CardDescription>Cada evento guarda el hash del anterior. La verificación recalcula la cadena completa al abrir esta página.</CardDescription>
        <p className="mt-3">
          {v.ok ? <Badge>Cadena íntegra</Badge> : <Badge>Cadena alterada en el evento N° {v.brokenSeq}</Badge>}
          <span className="ml-2 text-sm">{v.rows} eventos{v.lastEventAt ? ` · último: ${fmtDateTime(v.lastEventAt)}` : ""}</span>
        </p>
      </Card>

      <Card>
        <CardTitle>Paquetes de auditoría</CardTitle>
        <CardDescription>
          Cada paquete es un ZIP con un CSV por conjunto de datos y un manifest.json con el SHA-256 de cada archivo. No contiene notas clínicas, nombres ni RUT.
          La descarga queda registrada en la bitácora con el hash del ZIP.
        </CardDescription>
        <ul className="mt-4 space-y-4">
          {(Object.keys(AUDIT_PACKAGES) as AuditPackage[]).map((p) => (
            <li key={p} className="rounded-[0.625rem] border border-koinonos-border p-3">
              <p className="font-semibold">{AUDIT_PACKAGES[p].label}</p>
              <p className="text-sm">{AUDIT_PACKAGES[p].datasets.join(", ")}</p>
              <form method="get" action="/api/admin/auditoria/paquete" className="mt-2 flex flex-wrap items-end gap-3 text-sm">
                <input type="hidden" name="tipo" value={p} />
                <label className="flex flex-col">Desde<input className="min-h-11 rounded border border-koinonos-border px-2" type="date" name="desde" defaultValue={yearAgo()} /></label>
                <label className="flex flex-col">Hasta<input className="min-h-11 rounded border border-koinonos-border px-2" type="date" name="hasta" defaultValue={today()} /></label>
                <button className="min-h-11 rounded-[0.625rem] bg-koinonos-primary px-4 font-semibold text-white" type="submit">Descargar ZIP</button>
              </form>
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <CardTitle>Últimas exportaciones</CardTitle>
        {v.recentExports.length === 0 ? <p className="mt-3">Aún no se han exportado paquetes.</p> : (
          <ul className="mt-3 space-y-1 text-sm">
            {v.recentExports.map((e) => (
              <li key={`${e.entity_id}-${e.occurred_at.toISOString()}`}>
                {fmtDateTime(e.occurred_at)} · {e.entity_id} · SHA-256 <code className="break-all">{e.after_hash}</code>{e.metadata?.chain_ok === false ? " · cadena alterada" : ""}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
