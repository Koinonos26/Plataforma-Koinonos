import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { clp, fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { taxOverview } from "@/modules/billing-sii/application/overview";
import { dteTypeLabel, type DteType } from "@/modules/billing-sii/domain/dte";
import { B2bInvoiceForm, CafUploadForm, F29Recompute, PurchaseForm, RefundForm } from "@/modules/billing-sii/ui/tax-forms";
import { gatewayLabel, type CheckoutGateway } from "@/modules/payments/domain/payments";

export const metadata: Metadata = { title: "Tributario" };

const issuerText: Record<string, string> = { SPA: "Koinonos SpA", FOUNDATION: "Fundación" };
const statusText: Record<string, string> = {
  QUEUED: "En cola", SENT: "Enviado", ACCEPTED: "Aceptado", ACCEPTED_WITH_REPAIRS: "Aceptado con reparos", REJECTED: "Rechazado", CONTINGENCY: "Contingencia", CANCELLED: "Anulado",
};
const th = "border-b border-koinonos-border px-2 py-2 text-left font-semibold";
const td = "border-b border-koinonos-border px-2 py-2";

function currentPeriod() {
  const d = new Date(Date.now() - 4 * 3600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export default async function TributarioPage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/tributario");
  if (!can(s.role, "finance.billing")) redirect("/admin");
  const o = await taxOverview({ userId: s.sub, role: s.role });
  const label = (t: number) => dteTypeLabel[t as DteType] ?? `Tipo ${t}`;

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Tributario</h1>

      <Card>
        <CardTitle>Folios autorizados (CAF)</CardTitle>
        <CardDescription>Bajo 15 % de folios disponibles se abre una alerta. Sube el CAF descargado del SII para cada emisor y tipo.</CardDescription>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr><th className={th}>Emisor</th><th className={th}>Documento</th><th className={th}>Disponibles</th><th className={th}>Autorizados</th><th className={th}>Estado</th></tr></thead>
            <tbody>
              {o.stock.map((c) => (
                <tr key={`${c.issuer}-${c.dteType}`}>
                  <td className={td}>{issuerText[c.issuer] ?? c.issuer}</td>
                  <td className={td}>{label(c.dteType)}</td>
                  <td className={td}>{c.remaining}</td>
                  <td className={td}>{c.authorized}</td>
                  <td className={td}>{c.authorized === 0 ? <Badge>Sin CAF</Badge> : c.remainingPct < 15 ? <Badge>Bajo ({c.remainingPct.toFixed(0)} %)</Badge> : <span>{c.remainingPct.toFixed(0)} %</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4"><CafUploadForm /></div>
      </Card>

      <Card>
        <CardTitle>Documentos tributarios</CardTitle>
        <CardDescription>
          {o.queue.length === 0 ? "Aún no hay documentos." : o.queue.map((q) => `${issuerText[q.issuer] ?? q.issuer} · ${statusText[q.status] ?? q.status}: ${q.n}`).join(" · ")}
        </CardDescription>
        {o.recent.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr><th className={th}>Fecha</th><th className={th}>Emisor</th><th className={th}>Documento</th><th className={th}>Folio</th><th className={th}>Total</th><th className={th}>Estado</th><th className={th}>Detalle</th></tr></thead>
              <tbody>
                {o.recent.map((d) => (
                  <tr key={d.id}>
                    <td className={td}>{fmtDateTime(d.issuedAt ?? d.createdAt)}</td>
                    <td className={td}>{issuerText[d.issuer] ?? d.issuer}</td>
                    <td className={td}>{label(d.dteType)}{d.isBlind ? " · ciega" : ""}</td>
                    <td className={td}>{d.folio?.toString() ?? "—"}</td>
                    <td className={td}>{clp(Number(d.totalClp))}</td>
                    <td className={td}>{statusText[d.status] ?? d.status}{d.attempts > 1 ? ` (${d.attempts} intentos)` : ""}</td>
                    <td className={td}>{d.lastError ?? d.description ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Factura a empresa o institución</CardTitle>
          <CardDescription>La SpA emite factura afecta (33); la Fundación, exenta (34). La factura ciega pastoral toma la glosa de la bolsa, sin nombres de consultantes.</CardDescription>
          <div className="mt-3"><B2bInvoiceForm /></div>
        </Card>
        <Card>
          <CardTitle>Compras con IVA</CardTitle>
          <CardDescription>Registra facturas de proveedores para el crédito fiscal. El IVA de uso común se prorratea según las ventas afectas y exentas del año.</CardDescription>
          <div className="mt-3"><PurchaseForm defaultPeriod={currentPeriod()} /></div>
        </Card>
      </div>

      <Card>
        <CardTitle>Borradores F29</CardTitle>
        <CardDescription>Se calculan el día 1 de cada mes para el periodo anterior. Son borradores: la declaración se presenta en el sitio del SII.</CardDescription>
        {o.f29.length === 0 ? <p className="mt-3">Aún no hay borradores.</p> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr><th className={th}>Periodo</th><th className={th}>Emisor</th><th className={th}>Débito IVA</th><th className={th}>Crédito usable</th><th className={th}>Factor</th><th className={th}>IVA a pagar</th><th className={th}>Remanente</th><th className={th}>Retenciones</th><th className={th}>PPM</th><th className={th}>Total</th><th className={th}><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {o.f29.map((f) => (
                  <tr key={`${f.issuer}-${f.period}`}>
                    <td className={td}>{f.period.slice(0, 7)}</td>
                    <td className={td}>{issuerText[f.issuer] ?? f.issuer}</td>
                    <td className={td}>{clp(f.debit)}</td>
                    <td className={td}>{clp(f.creditUsable)}</td>
                    <td className={td}>{(f.factor * 100).toFixed(1)} %</td>
                    <td className={td}>{clp(f.ivaToPay)}</td>
                    <td className={td}>{clp(f.remanente)}</td>
                    <td className={td}>{clp(f.retentions)}</td>
                    <td className={td}>{clp(f.ppm)}</td>
                    <td className={`${td} font-semibold`}>{clp(f.total)}</td>
                    <td className={td}><F29Recompute issuer={f.issuer} period={f.period} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>Pagos recibidos y devoluciones</CardTitle>
        <CardDescription>La devolución se hace primero en la pasarela y después se emite la nota de crédito. En Khipu la devolución se paga por transferencia, fuera de la pasarela.</CardDescription>
        {o.payments.length === 0 ? <p className="mt-3">Aún no hay pagos.</p> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr><th className={th}>Fecha</th><th className={th}>Plan</th><th className={th}>Cuota</th><th className={th}>Medio</th><th className={th}>Monto</th><th className={th}>Devuelto</th><th className={th}><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {o.payments.map((p) => (
                  <tr key={p.id}>
                    <td className={td}>{p.paid_at ? fmtDateTime(p.paid_at) : "—"}</td>
                    <td className={td}>{p.plan_code ?? "—"}</td>
                    <td className={td}>{p.installment_no ?? "—"}</td>
                    <td className={td}>{gatewayLabel[p.gateway as CheckoutGateway] ?? p.gateway}</td>
                    <td className={td}>{clp(p.amount_clp)}</td>
                    <td className={td}>{p.refunded_clp > 0 ? clp(p.refunded_clp) : "—"}</td>
                    <td className={td}>{p.amount_clp - p.refunded_clp > 0 && <RefundForm paymentId={p.id} max={p.amount_clp - p.refunded_clp} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
