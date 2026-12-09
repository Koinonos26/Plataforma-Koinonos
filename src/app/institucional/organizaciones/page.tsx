import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { Alert } from "@/shared/ui/alert";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { listCampaigns, myClients } from "@/modules/org-idok/application/idok-service";
import { bagSummary } from "@/modules/pastoral-pae/application/bag-service";
import { bagKindLabel } from "@/modules/pastoral-pae/domain/bags";
import { CreateCampaignForm } from "@/modules/org-idok/ui/org-forms";
import { CreateBagForm } from "@/modules/pastoral-pae/ui/bag-forms";
import { institutionStatusView } from "@/modules/institutions/application/institution-service";
import { InstitutionStatusCard } from "@/modules/institutions/ui/institution-status-card";

export const metadata: Metadata = { title: "Organizaciones" };

const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "short", year: "numeric" });

/** IDOK-42 y bolsas anónimas por organización cliente. */
export default async function OrganizacionesPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/institucional/organizaciones");
  const ctx = { userId: s.sub, role: s.role };
  const staff = s.role === "ADMIN" || s.role === "SUPER_ADMIN";
  const finance = s.role === "FINANCE";
  const clients = await myClients(ctx);
  const campaigns = can(s.role, "org.idok.dashboard") ? await listCampaigns(ctx) : [];
  const bags = staff || finance
    ? await bagSummary(ctx, null)
    : (await Promise.all(clients.map((c) => bagSummary(ctx, c.id)))).flat();
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  // RR.HH. ve el estado de quienes lo autorizaron; el equipo Koinonos lo ve en la ficha.
  const statusByClient = s.role === "ORG_CLIENT_ADMIN"
    ? await Promise.all(clients.map(async (c) => ({ client: c, rows: await institutionStatusView(ctx, c.id) })))
    : [];

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Organizaciones</h1>
      <p><Link className="font-semibold underline" href="/institucional/organizaciones/programas">Programas: Crisis y Duelo, Retorno al Trabajo y contratos →</Link></p>
      <Alert tone="info">
        Este portal muestra datos agregados: las respuestas de IDOK-42 se informan en grupos de 5 o más personas y las bolsas muestran créditos, nunca quién los usó. La única excepción es el estado de atención de quienes lo autorizaron expresamente.
      </Alert>

      {statusByClient.map(({ client, rows }) => (
        <InstitutionStatusCard key={client.id} title={`Trabajadores derivados: estado de atención${clients.length > 1 ? ` · ${client.name}` : ""}`} audience="empresa" rows={rows} />
      ))}

      {can(s.role, "org.idok.dashboard") && (
        <Card>
          <CardTitle>Encuestas IDOK-42</CardTitle>
          <CardDescription>Agotamiento, vida laboral, liderazgo humilde, clima de rumor y Ley Karin{staff ? ", y rama pastoral cuando corresponde" : ""}.</CardDescription>
          {campaigns.length === 0 ? <p className="mt-3">Aún no hay encuestas.</p> : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">Encuesta</th><th className="py-2 pr-3">Organización</th><th className="py-2 pr-3">Período</th><th className="py-2 pr-3">Respuestas</th><th className="py-2">Estado</th></tr></thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id} className="border-b border-koinonos-border">
                      <td className="py-2 pr-3"><Link className="font-semibold underline" href={`/institucional/organizaciones/campanas/${c.id}`}>{c.title}</Link></td>
                      <td className="py-2 pr-3">{c.clientName}</td>
                      <td className="py-2 pr-3">{fmt(c.opensOn)} – {fmt(c.closesOn)}</td>
                      <td className="py-2 pr-3">{c.responses}</td>
                      <td className="py-2"><Badge>{c.status === "ABIERTA" ? "Abierta" : c.status === "CERRADA" ? "Cerrada" : "Programada"}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {staff && clients.length > 0 && (
            <details className="mt-6">
              <summary className="cursor-pointer font-semibold">Nueva encuesta</summary>
              <div className="mt-4"><CreateCampaignForm clients={clients} /></div>
            </details>
          )}
        </Card>
      )}

      <Card>
        <CardTitle>Bolsas de atención</CardTitle>
        <CardDescription>Se facturan como &quot;Bolsa Institucional Anónima N° X&quot;, sin nombres ni RUT.</CardDescription>
        {bags.length === 0 ? <p className="mt-3">No hay bolsas registradas.</p> : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">N°</th><th className="py-2 pr-3">Tipo</th>{(staff || finance) && <th className="py-2 pr-3">Organización</th>}<th className="py-2 pr-3">Vigencia</th><th className="py-2 pr-3">Créditos</th><th className="py-2 pr-3">Usados</th><th className="py-2">Disponibles</th></tr></thead>
              <tbody>
                {bags.map((b) => (
                  <tr key={b.publicNumber} className="border-b border-koinonos-border">
                    <td className="py-2 pr-3">{staff || finance ? <Link className="font-semibold underline" href={`/institucional/organizaciones/bolsas/${b.publicNumber}`}>{b.publicNumber}</Link> : b.publicNumber}</td>
                    <td className="py-2 pr-3">{bagKindLabel[b.kind]}</td>
                    {(staff || finance) && <td className="py-2 pr-3">{clientName.get(b.clientId) ?? "—"}</td>}
                    <td className="py-2 pr-3">{fmt(b.validFrom)} – {fmt(b.validUntil)}</td>
                    <td className="py-2 pr-3">{b.creditsTotal}</td>
                    <td className="py-2 pr-3">{b.creditsUsed}</td>
                    <td className="py-2">{b.creditsLeft}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {staff && clients.length > 0 && (
          <details className="mt-6">
            <summary className="cursor-pointer font-semibold">Nueva bolsa</summary>
            <div className="mt-4"><CreateBagForm clients={clients} /></div>
          </details>
        )}
      </Card>
    </div>
  );
}
