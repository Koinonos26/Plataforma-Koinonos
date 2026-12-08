import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { clp, fmtDate, fmtDateTime } from "@/shared/lib/format";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { myClients } from "@/modules/org-idok/application/idok-service";
import { enabledPrograms, listContracts, listCrisis, listRetainers, rtwEmployerView } from "@/modules/ola1/application/programs-service";
import { crisisEventLabel, crisisKindLabel, rtwStatusLabel, slaLabel, slaState } from "@/modules/ola1/domain/programs";
import { comboBreakdown, installments, planBaseBreakdown } from "@/modules/ola1/domain/pricing";
import { ContractForm, CrisisRequestForm, RetainerForm } from "@/modules/ola1/ui/program-forms";

export const metadata: Metadata = { title: "Programas institucionales" };

/** Crisis y Duelo, Retorno al Trabajo (vista del empleador) y contratos UnACh/CALA. */
export default async function ProgramasInstitucionalesPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/institucional/organizaciones/programas");
  const ctx = { userId: s.sub, role: s.role };
  const staff = s.role === "ADMIN" || s.role === "SUPER_ADMIN";
  const on = await enabledPrograms();
  const clients = await myClients(ctx);
  const [crisis, retainers, contracts, rtw] = await Promise.all([
    on.crisis ? listCrisis(ctx) : [],
    on.crisis ? listRetainers(ctx) : [],
    on.inst ? listContracts(ctx) : [],
    on.rtw && !staff && s.role !== "FINANCE" ? Promise.all(clients.map(async (c) => ({ org: c, rows: await rtwEmployerView(ctx, c.id) }))) : [],
  ]);
  const name = new Map(clients.map((c) => [c.id, c.name]));
  const pb = planBaseBreakdown(), combo = comboBreakdown();

  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/institucional/organizaciones">← Organizaciones</Link></p>
      <h1 className="font-display text-3xl font-bold">Programas institucionales</h1>

      <Card>
        <CardTitle>Respuesta ante Crisis y Duelo</CardTitle>
        <CardDescription>Activación del equipo clínico en menos de 24 horas hábiles. El retainer anual (25 UF) incluye 2 contenciones breves; una intervención compleja cuesta 60 UF por evento e incluye seguimiento a 30 días.</CardDescription>
        {!on.crisis ? <Alert tone="info" className="mt-4">Este programa aún no está habilitado.</Alert> : (
          <>
            {(clients.length > 0 && s.role !== "FINANCE") && <div className="mt-4"><CrisisRequestForm orgs={clients} /></div>}
            {crisis.length > 0 && (
              <div className="mt-6 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">Solicitud</th><th className="py-2 pr-3">Organización</th><th className="py-2 pr-3">Evento</th><th className="py-2 pr-3">Plazo</th><th className="py-2 pr-3">Estado</th><th className="py-2">Cobro</th></tr></thead>
                  <tbody>
                    {crisis.map((c) => {
                      const sla = slaState(c.slaDueAt, c.firstResponseAt);
                      return (
                        <tr key={c.id} className="border-b border-koinonos-border">
                          <td className="py-2 pr-3">{fmtDateTime(c.requestedAt)}</td>
                          <td className="py-2 pr-3">{c.orgName}</td>
                          <td className="py-2 pr-3">{crisisEventLabel[c.eventType as keyof typeof crisisEventLabel]} · {crisisKindLabel[c.kind as keyof typeof crisisKindLabel]}</td>
                          <td className="py-2 pr-3">{fmtDateTime(c.slaDueAt)} <Badge>{slaLabel[sla]}</Badge></td>
                          <td className="py-2 pr-3">{c.followupDoneOn ? "Seguimiento realizado" : c.closedAt ? `Cerrada · seguimiento ${fmtDate(c.followupDueOn)}` : c.firstResponseAt ? "En intervención" : "Esperando contacto"}</td>
                          <td className="py-2">{c.billableUf === null ? "Por cotizar" : c.billableUf === 0 ? "Incluida" : `${c.billableUf} UF`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {retainers.length > 0 && (
              <p className="mt-4 text-sm">Retainers vigentes: {retainers.map((r) => `${name.get(r.organizationId) ?? "Organización"} (${fmtDate(r.validFrom)} – ${fmtDate(r.validUntil)}, ${r.briefUsed} de ${r.includedInterventions} contenciones usadas)`).join("; ")}.</p>
            )}
            {staff && clients.length > 0 && (
              <details className="mt-6"><summary className="cursor-pointer font-semibold">Nuevo retainer</summary><div className="mt-4"><RetainerForm orgs={clients} /></div></details>
            )}
          </>
        )}
      </Card>

      {!staff && s.role !== "FINANCE" && (
        <Card>
          <CardTitle>Retorno al Trabajo</CardTitle>
          <CardDescription>Avance de las personas que autorizaron compartirlo. No incluye nombres, diagnósticos ni contenido de las sesiones.</CardDescription>
          {!on.rtw ? <Alert tone="info" className="mt-4">Este programa aún no está habilitado.</Alert>
            : rtw.every((x) => x.rows.length === 0) ? <p className="mt-3">No hay casos con autorización para compartir.</p> : rtw.map((x) => x.rows.length > 0 && (
              <div key={x.org.id} className="mt-4 overflow-x-auto">
                <h3 className="font-semibold">{x.org.name}</h3>
                <table className="mt-2 w-full text-left text-sm">
                  <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">Caso</th><th className="py-2 pr-3">Período</th><th className="py-2 pr-3">Hitos</th><th className="py-2 pr-3">Próxima tripartita</th><th className="py-2">Estado</th></tr></thead>
                  <tbody>
                    {x.rows.map((r) => (
                      <tr key={r.case_ref} className="border-b border-koinonos-border">
                        <td className="py-2 pr-3 font-mono">{r.case_ref}</td>
                        <td className="py-2 pr-3">{fmtDate(r.started_on)} – {fmtDate(r.ends_on)}</td>
                        <td className="py-2 pr-3">{r.core_done}/{r.core_total}</td>
                        <td className="py-2 pr-3">{r.next_tripartite ? fmtDate(r.next_tripartite) : "—"}</td>
                        <td className="py-2">{rtwStatusLabel[r.status as keyof typeof rtwStatusLabel]}{r.followup_60_done ? " · seguimiento 60 días listo" : r.followup_30_done ? " · seguimiento 30 días listo" : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
        </Card>
      )}

      <Card>
        <CardTitle>Contratos institucionales</CardTitle>
        <CardDescription>
          Plan Base {clp(pb.annual)} al año (plataforma {clp(pb.platform)} + bolsa de 142 atenciones {clp(pb.bag)} con 15 % de descuento), en 12 cuotas de {clp(installments(pb.annual, 12)[0]!)}.
          Combo {clp(combo.total)}: Plan Base + 8 casos de Retorno al Trabajo ({clp(combo.rtw)}) + retainer de crisis ({clp(combo.retainer)} a UF de referencia).
        </CardDescription>
        {!on.inst ? <Alert tone="info" className="mt-4">Este programa aún no está habilitado.</Alert> : (
          <>
            {contracts.length === 0 ? <p className="mt-3">No hay contratos registrados.</p> : (
              <ul className="mt-4 divide-y divide-koinonos-border">
                {contracts.map((c) => (
                  <li key={c.id} className="py-2">
                    <strong>{name.get(c.organizationId) ?? "Institución"}</strong> · {c.kind === "COMBO" ? "Combo integral" : "Plan Base"} · {clp(c.annualClp)} en {c.installments} cuotas · {fmtDate(c.validFrom)} – {fmtDate(c.validUntil)}{c.bagPublicNumber ? ` · Bolsa N° ${c.bagPublicNumber}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {staff && clients.length > 0 && (
              <details className="mt-6"><summary className="cursor-pointer font-semibold">Registrar contrato</summary>
                <div className="mt-4">
                  <ContractForm orgs={clients}
                    retainers={retainers.map((r) => ({ id: r.id, organizationId: r.organizationId, label: `${fmtDate(r.validFrom)} – ${fmtDate(r.validUntil)}` }))}
                    prices={{ planBase: pb.annual, combo: combo.total, planBaseCuota: installments(pb.annual, 12)[0]!, comboCuota: installments(combo.total, 12)[0]! }} />
                </div>
              </details>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
