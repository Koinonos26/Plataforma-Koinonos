import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { clp, fmtDate, fmtDateTime } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { settlementDetail, SettlementError } from "@/modules/retention/application/monthly-service";
import { koinonosRut, monthlyStatusLabel } from "@/modules/retention/domain/monthly";
import { InvoiceUploadForm } from "@/modules/retention/ui/settlement-forms";

export const metadata: Metadata = { title: "Liquidación mensual" };

const invoiceStatus: Record<string, string> = { VALIDATED: "Validado", PENDING_REVIEW: "En revisión de Finanzas", REJECTED: "Rechazado" };
const lineKind: Record<string, string> = { ATENCION: "Atención", INASISTENCIA: "Inasistencia o cancelación tardía", CUOTA_GRUPAL: "Cuota de programa grupal" };

export default async function LiquidacionPage({ params }: { params: Promise<{ settlementId: string }> }) {
  const { ctx } = await clinicianContext("clinical.wallet");
  const { settlementId } = await params;
  const d = await settlementDetail(ctx, settlementId).catch((e) => {
    if (e instanceof SettlementError || (e && typeof e === "object" && "issues" in e)) notFound();
    throw e;
  });
  const m = d.settlement;
  const society = m.taxRegime === "PROFESSIONAL_SOCIETY";
  const docLabel = society ? "factura exenta" : "boleta de honorarios electrónica";
  const canUpload = ["NOTICE_SENT", "ROLLED_OVER"].includes(m.status) && !d.invoices.some((i) => i.status !== "REJECTED");
  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/clinico/billetera">Volver a mi billetera</Link></p>
      <h1 className="font-display text-3xl font-bold">Liquidación N° {m.settlementNo} · <span className="capitalize">{m.periodLabel}</span></h1>
      <p><Badge>{monthlyStatusLabel[m.status]}</Badge></p>

      <Card>
        <CardTitle>Cálculo</CardTitle>
        <table className="mt-3 w-full text-left text-sm">
          <caption className="sr-only">Detalle del cálculo</caption>
          <tbody>
            <tr className="border-b border-koinonos-border"><th scope="row" className="py-2">Total de atenciones recaudadas</th><td>{clp(m.totalAtencionesClp)}</td></tr>
            <tr className="border-b border-koinonos-border"><th scope="row" className="py-2">Descuento plataforma ({(100 - m.tierPct).toLocaleString("es-CL")} %, nivel {m.meritLevel})</th><td>− {clp(m.descuentoPlataformaClp)}</td></tr>
            <tr className="border-b border-koinonos-border"><th scope="row" className="py-2">Monto bruto a boletear</th><td className="font-semibold">{clp(m.montoBrutoBoletaClp)}</td></tr>
            <tr className="border-b border-koinonos-border"><th scope="row" className="py-2">Retención SII ({m.retentionPct.toLocaleString("es-CL")} %{society ? ", Sociedad de Profesionales" : ""})</th><td>− {clp(m.retencionSiiClp)}</td></tr>
            <tr><th scope="row" className="py-2">Líquido a pagar</th><td className="font-display text-xl font-bold">{clp(m.liquidoAPagarClp)}</td></tr>
          </tbody>
        </table>
        <p className="mt-2 text-sm">{m.sessionsCompleted} atenciones · {m.sessionsNoShow} inasistencias pagadas · {m.groupInstallments} cuotas grupales.</p>
      </Card>

      {m.glosa && (
        <Card>
          <CardTitle>Glosa obligatoria</CardTitle>
          <CardDescription>Cópiala tal cual en la descripción de tu {docLabel}.</CardDescription>
          <p className="mt-3 rounded-[0.625rem] border border-koinonos-border bg-white p-3 font-mono text-sm">{m.glosa}</p>
          <p className="mt-2 text-sm">Receptor: Koinonos SpA, RUT {koinonosRut}. Monto bruto: {clp(m.montoBrutoBoletaClp)}.</p>
        </Card>
      )}

      {d.calendar && (
        <Card>
          <CardTitle>Calendario</CardTitle>
          <ul className="mt-2 space-y-1 text-sm">
            <li>Cierre del mes: {fmtDateTime(d.calendar.close_at)}</li>
            <li>Aviso: {fmtDateTime(d.calendar.notice_at)}</li>
            <li>Plazo para el Lote 1: {fmtDateTime(d.calendar.window1_end)} · pago el {fmtDate(`${d.calendar.batch1On}T12:00:00Z`)}</li>
            <li>Recepción del Lote 2: hasta el día 9 · pago el {fmtDate(`${d.calendar.batch2On}T12:00:00Z`)}</li>
            <li>Documentos recibidos después pasan al Lote 1 del mes siguiente.</li>
          </ul>
          {d.batch && <p className="mt-2 font-semibold">Pagada en el Lote {d.batch.batchNo} del {fmtDate(`${d.batch.payOn}T12:00:00Z`)}.</p>}
        </Card>
      )}

      <Card>
        <CardTitle>Documento tributario</CardTitle>
        {d.invoices.length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {d.invoices.map((i) => (
              <li key={i.id} className="rounded-[0.625rem] border border-koinonos-border p-3">
                {i.doc_kind === "BHE" ? "BHE" : "Factura exenta"} N° {i.folio} · {clp(i.gross_clp)} · recibido {fmtDateTime(i.received_at)} · <strong>{invoiceStatus[i.status] ?? i.status}</strong>
                {i.review_note && <span className="block">Nota de Finanzas: {i.review_note}</span>}
                <a className="block underline" href={`/api/liquidaciones/documentos/${i.id}`}>Descargar</a>
              </li>
            ))}
          </ul>
        )}
        {canUpload ? (
          <div className="mt-4"><InvoiceUploadForm settlementId={m.id} grossClp={m.montoBrutoBoletaClp} docLabel={docLabel} receiverRut={koinonosRut} /></div>
        ) : m.status === "OPEN" || m.status === "CLOSED" ? (
          <p className="mt-3">Podrás subir tu documento cuando recibas el aviso del día 2.</p>
        ) : null}
      </Card>

      {d.lines.length > 0 && (
        <Card>
          <details>
            <summary className="cursor-pointer font-semibold">Prestaciones incluidas ({d.lines.length})</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {d.lines.map((l) => <li key={l.id}>{fmtDate(l.createdAt)} · {lineKind[l.kind]} · {clp(Number(l.netCollectedClp))}</li>)}
            </ul>
          </details>
        </Card>
      )}
    </div>
  );
}
