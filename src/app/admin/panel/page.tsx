import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { clp } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { tax } from "@/config/koinonos.config";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { executivePanel, santiagoMonth } from "@/modules/executive/application/panel";
import { addMonths } from "@/modules/executive/domain/cashflow";
import { gatewayLabel, type CheckoutGateway } from "@/modules/payments/domain/payments";

export const metadata: Metadata = { title: "Panel ejecutivo" };

const th = "border-b border-koinonos-border px-2 py-2 text-left font-semibold";
const td = "border-b border-koinonos-border px-2 py-2";
const professionText: Record<string, string> = { PSYCHOLOGIST: "Psicología", PSYCHIATRIST: "Psiquiatría adultos", PSYCHIATRIST_IJ: "Psiquiatría IJ", MEV_PHYSICIAN: "Medicina (MEV)" };
const apptText: Record<string, string> = { SCHEDULED: "Agendadas", CONFIRMED: "Confirmadas", COMPLETED: "Realizadas", NO_SHOW: "No asistió", CANCELLED_BY_PATIENT: "Canceladas por paciente", CANCELLED_BY_PROVIDER: "Canceladas por profesional" };
const monthName = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString("es-CL", { month: "long", year: "numeric", timeZone: "UTC" });

export default async function PanelPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/panel");
  if (!can(s.role, "executive.panel")) redirect("/admin");
  const { mes } = await searchParams;
  const current = santiagoMonth();
  const month = mes && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) && mes <= current ? mes : current;
  const p = await executivePanel({ userId: s.sub, role: s.role }, month);
  const k = p.kpis;
  const ij = k.psychiatry_ij;
  const incidents = Object.entries(k.open_incidents);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-3xl font-bold">Panel ejecutivo</h1>
        <nav aria-label="Mes" className="flex items-center gap-2 text-sm">
          <Link className="underline" href={`/admin/panel?mes=${addMonths(month, -1)}`}>Mes anterior</Link>
          <span className="font-semibold capitalize">{monthName(month)}</span>
          {month < current && <Link className="underline" href={`/admin/panel?mes=${addMonths(month, 1)}`}>Mes siguiente</Link>}
        </nav>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><p className="text-sm">MRR (planes en cuotas)</p><p className="font-display text-3xl font-bold">{clp(k.mrr_clp)}</p></Card>
        <Card><p className="text-sm">Recaudado en el mes</p><p className="font-display text-3xl font-bold">{clp(k.collected_clp)}</p></Card>
        <Card>
          <p className="text-sm">Churn PAT</p>
          <p className="font-display text-3xl font-bold">{p.patChurnPct === null ? "—" : `${p.patChurnPct} %`}</p>
          <p className="text-xs">{k.pat.churned} de {k.pat.base} planes · {k.pat.in_retry} en reintento</p>
        </Card>
        <Card>
          <p className="text-sm">Psiquiatría IJ</p>
          <p className="font-display text-3xl font-bold">{ij.used} / {ij.capacity}</p>
          {ij.alert ? <Badge>Sobre 85 %: se abre la válvula de desborde</Badge> : <p className="text-xs">{ij.pct ?? 0} % de los cupos del mes</p>}
        </Card>
      </div>

      {incidents.length > 0 && (
        <Card>
          <CardTitle>Incidentes abiertos</CardTitle>
          <p className="mt-2 text-sm">{incidents.map(([kind, n]) => `${kind}: ${n}`).join(" · ")}</p>
          <Link className="text-sm underline" href="/admin/operaciones">Ver en Operaciones</Link>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Ocupación por especialidad</CardTitle>
          <CardDescription>Minutos agendados sobre minutos de agenda publicados en el mes.</CardDescription>
          {k.occupancy.length === 0 ? <p className="mt-3">Sin agenda publicada.</p> : (
            <table className="mt-3 w-full text-sm">
              <thead><tr><th className={th}>Especialidad</th><th className={th}>Disponible</th><th className={th}>Agendado</th><th className={th}>Ocupación</th></tr></thead>
              <tbody>{k.occupancy.map((o) => (
                <tr key={o.profession}><td className={td}>{professionText[o.profession] ?? o.profession}</td><td className={td}>{Math.round(o.available_min / 60)} h</td><td className={td}>{Math.round(o.booked_min / 60)} h</td><td className={td}>{o.pct === null ? "—" : `${o.pct} %`}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
        <Card>
          <CardTitle>NPS por segmento</CardTitle>
          <CardDescription>Nota a la plataforma de los últimos 3 meses: % de promotores (9–10) menos % de detractores (0–6).</CardDescription>
          {k.nps.length === 0 ? <p className="mt-3">Aún no hay respuestas.</p> : (
            <table className="mt-3 w-full text-sm">
              <thead><tr><th className={th}>Segmento</th><th className={th}>Respuestas</th><th className={th}>NPS</th><th className={th}>Nota al especialista</th></tr></thead>
              <tbody>{k.nps.map((n) => (
                <tr key={n.segment}><td className={td}>{n.segment}</td><td className={td}>{n.n}</td><td className={td}>{n.nps}</td><td className={td}>{n.specialist_avg ?? "—"}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>
        <Card>
          <CardTitle>Recaudación por medio de pago</CardTitle>
          {Object.keys(k.collected_by_gateway).length === 0 ? <p className="mt-3">Sin pagos en el mes.</p> : (
            <ul className="mt-3 space-y-1 text-sm">{Object.entries(k.collected_by_gateway).map(([g, v]) => <li key={g}>{gatewayLabel[g as CheckoutGateway] ?? g}: {clp(Number(v))}</li>)}</ul>
          )}
        </Card>
        <Card>
          <CardTitle>Sesiones del mes y planes activos</CardTitle>
          <ul className="mt-3 space-y-1 text-sm">
            {Object.entries(k.appointments).map(([st, n]) => <li key={st}>{apptText[st] ?? st}: {String(n)}</li>)}
            {Object.entries(k.active_plans).map(([code, n]) => <li key={code}>Plan {code}: {String(n)} activos</li>)}
          </ul>
        </Card>
      </div>

      <Card>
        <CardTitle>Flujo de caja proyectado (6 meses)</CardTitle>
        <CardDescription>
          Entradas: cuotas por cobrar (lo atrasado se suma al primer mes). Pago a profesionales: {(100 - p.platformSharePct).toFixed(1)} % de lo cobrado el mes anterior, con la retención de boletas de honorarios enterada en el F29.
          PPM {tax.ppmPct} % sobre ingresos. Reserva IDPC {tax.idpcProPymePct} % sobre el margen de la plataforma, sin descontar gastos (cota superior).
          El primer mes incluye el F29 en borrador y las liquidaciones pendientes.
        </CardDescription>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr><th className={th}>Mes</th><th className={th}>Entradas</th><th className={th}>Profesionales (líquido)</th><th className={th}>Retención BHE</th><th className={th}>PPM</th><th className={th}>F29 borrador</th><th className={th}>Reserva IDPC</th><th className={th}>Neto</th><th className={th}>Acumulado</th></tr></thead>
            <tbody>{p.cashflow.map((r) => (
              <tr key={r.month}>
                <td className={`${td} capitalize`}>{monthName(r.month)}</td>
                <td className={td}>{clp(r.inflowClp)}</td>
                <td className={td}>{clp(r.payoutsNetClp)}</td>
                <td className={td}>{clp(r.bheRetentionClp)}</td>
                <td className={td}>{clp(r.ppmClp)}</td>
                <td className={td}>{r.f29OtherClp ? clp(r.f29OtherClp) : "—"}</td>
                <td className={td}>{clp(r.idpcReserveClp)}</td>
                <td className={`${td} font-semibold`}>{clp(r.netClp)}</td>
                <td className={td}>{clp(r.cumulativeClp)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
