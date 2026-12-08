import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { clp, fmtDate, fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { financeOverview } from "@/modules/retention/application/monthly-service";
import { monthLabel, monthlyStatusLabel, type MonthlyStatus } from "@/modules/retention/domain/monthly";
import { InvoiceReviewForm } from "@/modules/retention/ui/settlement-forms";

export const metadata: Metadata = { title: "Liquidaciones" };

const extractionText: Record<string, string> = { XML: "XML del SII", PDF_TEXT: "texto del PDF", DECLARED: "solo datos declarados" };

export default async function LiquidacionesAdminPage({ searchParams }: { searchParams: Promise<{ periodo?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/liquidaciones");
  if (!can(s.role, "finance.billing")) redirect("/admin");
  const { periodo } = await searchParams;
  const o = await financeOverview({ userId: s.sub, role: s.role }, periodo && /^\d{4}-\d{2}-01$/.test(periodo) ? periodo : undefined);
  const totals = o.settlements.reduce((a, m) => ({ bruto: a.bruto + m.montoBrutoBoletaClp, ret: a.ret + m.retencionSiiClp, liq: a.liq + m.liquidoAPagarClp }), { bruto: 0, ret: 0, liq: 0 });
  const byStatus = o.settlements.reduce<Record<string, number>>((a, m) => ({ ...a, [m.status]: (a[m.status] ?? 0) + 1 }), {});

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Liquidaciones mensuales</h1>

      {o.periods.length > 1 && (
        <nav aria-label="Periodos" className="flex flex-wrap gap-2">
          {o.periods.map((p) => (
            <Link key={p} href={`/admin/liquidaciones?periodo=${p}`} aria-current={p === o.period ? "page" : undefined}
              className={`rounded-full border px-3 py-1 text-sm capitalize ${p === o.period ? "border-koinonos-secondary bg-koinonos-tint-secondary font-semibold" : "border-koinonos-border"}`}>
              {monthLabel(p)}
            </Link>
          ))}
        </nav>
      )}

      {!o.period ? <Card><CardDescription>Aún no hay liquidaciones. Se generan al cierre de cada mes.</CardDescription></Card> : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card><p className="text-sm">Bruto a boletear</p><p className="font-display text-3xl font-bold">{clp(totals.bruto)}</p></Card>
            <Card><p className="text-sm">Retención SII</p><p className="font-display text-3xl font-bold">{clp(totals.ret)}</p></Card>
            <Card><p className="text-sm">Líquido a pagar</p><p className="font-display text-3xl font-bold">{clp(totals.liq)}</p></Card>
          </div>

          {o.calendar && (
            <Card>
              <CardTitle className="capitalize">Calendario · {monthLabel(o.period)}</CardTitle>
              <ul className="mt-2 space-y-1 text-sm">
                <li>Cierre: {fmtDateTime(o.calendar.close_at)} · aviso: {fmtDateTime(o.calendar.notice_at)}</li>
                <li>Lote 1: documentos hasta {fmtDateTime(o.calendar.window1_end)}, pago el {fmtDate(`${o.calendar.batch1On}T12:00:00Z`)}</li>
                <li>Lote 2: documentos del día 5 al 9, pago el {fmtDate(`${o.calendar.batch2On}T12:00:00Z`)}</li>
              </ul>
              <p className="mt-2 text-sm">{Object.entries(byStatus).map(([k, n]) => `${monthlyStatusLabel[k as MonthlyStatus]}: ${n}`).join(" · ")}</p>
            </Card>
          )}

          <Card>
            <CardTitle>Documentos en revisión manual</CardTitle>
            <CardDescription>Quedan aquí cuando el receptor o el monto no se pudieron leer del archivo. Revisa el documento antes de aprobar.</CardDescription>
            {o.pending.length === 0 ? <p className="mt-3">No hay documentos pendientes.</p> : (
              <ul className="mt-3 space-y-3">
                {o.pending.map((p) => (
                  <li key={p.id} className="rounded-[0.625rem] border border-koinonos-border p-3">
                    <p className="font-semibold">{p.name} · Liquidación N° {p.settlement_no}</p>
                    <p className="text-sm">{p.doc_kind === "BHE" ? "BHE" : "Factura exenta"} N° {p.folio} · emisor {p.issuer_rut} · {clp(p.gross_clp)} · lectura: {extractionText[p.extraction] ?? p.extraction} · {fmtDateTime(p.received_at)}</p>
                    <a className="text-sm underline" href={`/api/liquidaciones/documentos/${p.id}`}>Descargar documento</a>
                    <div className="mt-2"><InvoiceReviewForm invoiceId={p.id} /></div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardTitle>Profesionales</CardTitle>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Liquidaciones del periodo</caption>
                <thead><tr className="border-b border-koinonos-border"><th scope="col" className="py-2">N°</th><th scope="col">Profesional</th><th scope="col">Estado</th><th scope="col">Total</th><th scope="col">Tier</th><th scope="col">Bruto</th><th scope="col">Retención</th><th scope="col">Líquido</th></tr></thead>
                <tbody>
                  {o.settlements.map((m) => (
                    <tr key={m.id} className="border-b border-koinonos-border">
                      <th scope="row" className="py-2">{m.settlementNo}</th><td>{m.practitionerName}</td><td><Badge>{monthlyStatusLabel[m.status]}</Badge></td>
                      <td>{clp(m.totalAtencionesClp)}</td><td>{m.tierPct} %</td><td>{clp(m.montoBrutoBoletaClp)}</td><td>{clp(m.retencionSiiClp)}</td><td className="font-semibold">{clp(m.liquidoAPagarClp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <Card>
        <CardTitle>Lotes de pago</CardTitle>
        <CardDescription>El proceso automático arma cada lote el día de pago (o el siguiente día hábil bancario). Descarga la nómina para cargarla en el banco.</CardDescription>
        {o.batches.length === 0 ? <p className="mt-3">Aún no hay lotes.</p> : (
          <ul className="mt-3 space-y-2 text-sm">
            {o.batches.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[0.625rem] border border-koinonos-border p-3">
                <span><span className="capitalize">{monthLabel(b.period)}</span> · Lote {b.batchNo} · pago {fmtDate(`${b.payOn}T12:00:00Z`)} · {b.settlements} liquidaciones · {clp(b.totalLiquidoClp)}</span>
                <a className="underline" href={`/api/admin/liquidaciones/lotes/${b.id}/nomina`}>Nómina BCI (Excel)</a>
                {" · "}
                <a className="underline" href={`/api/admin/liquidaciones/lotes/${b.id}/nomina?formato=csv`}>CSV</a>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
