import type { Metadata } from "next";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Progress } from "@/shared/ui/progress";
import { clp, fmtDate } from "@/shared/lib/format";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import Link from "next/link";
import { walletOverview } from "@/modules/retention/application/wallet-service";
import { mySettlements } from "@/modules/retention/application/monthly-service";
import { monthlyStatusLabel } from "@/modules/retention/domain/monthly";
import { PayoutAccountForm } from "@/modules/retention/ui/settlement-forms";

export const metadata: Metadata = { title: "Billetera" };

const levelText = { BASE: "Base", SENIOR: "Senior", LEADER: "Líder" } as const;
const regimeText = { BHE: "Boleta de Honorarios", PROFESSIONAL_SOCIETY: "Sociedad de Profesionales" } as const;
const monthName = (k: string) => new Date(`${k}-15T12:00:00Z`).toLocaleDateString("es-CL", { month: "long", year: "numeric", timeZone: "UTC" });

export default async function BilleteraPage() {
  const { ctx } = await clinicianContext("clinical.wallet");
  const [w, monthly] = await Promise.all([walletOverview(ctx), mySettlements(ctx)]);
  const c = w.tax.comparator;
  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold">Mi billetera</h1>

      {monthly.notifications.length > 0 && (
        <Card role="status">
          <CardTitle>Avisos</CardTitle>
          <ul className="mt-2 space-y-2">
            {monthly.notifications.map((n) => (
              <li key={n.id}>
                <p className="font-semibold">{n.title}</p>
                <p className="whitespace-pre-line text-sm">{n.body}</p>
                {n.link && <a className="text-sm underline" href={n.link}>Ver liquidación</a>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardTitle>Liquidaciones mensuales</CardTitle>
        <CardDescription>
          El mes cierra el último día a las 23:59. El día 2 a las 09:00 recibes el aviso con el monto bruto y la glosa; sube tu documento hasta el día 4 a las 18:00 para cobrar en el Lote 1 (día 5).
          Lo recibido entre el 5 y el 9 se paga en el Lote 2 (día 10); después del día 10 pasa al Lote 1 del mes siguiente.
        </CardDescription>
        {monthly.settlements.length === 0 ? <p className="mt-3">Aún no hay liquidaciones mensuales.</p> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Liquidaciones mensuales</caption>
              <thead><tr className="border-b border-koinonos-border"><th scope="col" className="py-2">N°</th><th scope="col">Mes</th><th scope="col">Estado</th><th scope="col">Bruto a boletear</th><th scope="col">Líquido</th></tr></thead>
              <tbody>
                {monthly.settlements.map((m) => (
                  <tr key={m.id} className="border-b border-koinonos-border">
                    <th scope="row" className="py-2"><Link className="underline" href={`/clinico/billetera/liquidaciones/${m.id}`}>{m.settlementNo}</Link></th>
                    <td className="capitalize">{m.periodLabel}</td>
                    <td><Badge>{monthlyStatusLabel[m.status]}</Badge></td>
                    <td>{clp(m.montoBrutoBoletaClp)}</td>
                    <td className="font-semibold">{clp(m.liquidoAPagarClp)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>Cuenta para el pago</CardTitle>
        <CardDescription>El líquido se transfiere a esta cuenta en la nómina del lote. El número queda cifrado.</CardDescription>
        <div className="mt-3"><PayoutAccountForm current={monthly.account} /></div>
      </Card>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-sm">Este mes · bruto</p><p className="font-display text-3xl font-bold">{clp(w.current.gross)}</p><p className="text-sm">{w.current.sessions} sesiones · {w.current.noShows} inasistencias pagadas</p></Card>
        <Card><p className="text-sm">Retención</p><p className="font-display text-3xl font-bold">{clp(w.current.retention)}</p><p className="text-sm">{w.tax.retentionPct.toLocaleString("es-CL")} % · {regimeText[w.tax.regime]}</p></Card>
        <Card><p className="text-sm">Líquido a pagar</p><p className="font-display text-3xl font-bold">{clp(w.current.net)}</p><p className="text-sm">Se paga con la liquidación mensual</p></Card>
      </div>

      {w.held.count > 0 && (
        <Card role="status">
          <CardTitle>Prestaciones retenidas: {w.held.count}</CardTitle>
          <CardDescription>
            {clp(w.held.netClp)} líquidos ({clp(w.held.grossClp)} brutos) quedan retenidos porque el plan del paciente tiene una cuota PAT impaga o un contracargo.
            Se liberan automáticamente cuando la cuota se recupera y entran a la liquidación de ese mes.
          </CardDescription>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Pilar 1 · Escalera de mérito</CardTitle>
          <CardDescription>Porcentaje sobre el valor íntegro de la boleta de cada prestación ejecutada y cobrada, incluidas las inasistencias y cancelaciones con menos de 24 horas. La comisión de la pasarela de pago la absorbe Koinonos.</CardDescription>
          <ol className="mt-4 space-y-2">
            {w.merit.ladder.map((l) => (
              <li key={l.level} className={`rounded-[0.625rem] border p-3 ${l.level === w.merit.level ? "border-koinonos-secondary bg-koinonos-tint-secondary" : "border-koinonos-border"}`}>
                <p className="font-semibold">{levelText[l.level]} · {l.sharePct} % {l.level === w.merit.level && <Badge>Tu nivel</Badge>}</p>
                <p className="text-sm">{l.criteria}</p>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-sm">Meses activos: {w.merit.monthsActive} · Cierre de ciclos: {w.merit.cycleClosurePct === null ? "sin datos" : `${w.merit.cycleClosurePct.toLocaleString("es-CL")} %`}</p>
          {w.merit.progress.next && (
            <div className="mt-2">
              <p className="font-semibold">{w.merit.progress.eligible ? `Cumples los requisitos para ${levelText[w.merit.progress.next]}: Finanzas lo aplicará en el próximo cierre.` : `Para llegar a ${levelText[w.merit.progress.next]}:`}</p>
              {!w.merit.progress.eligible && <ul className="list-disc pl-5 text-sm">{w.merit.progress.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
            </div>
          )}
        </Card>

        <Card>
          <CardTitle>Pilar 2 · Régimen tributario</CardTitle>
          <CardDescription>
            Retención de boleta de honorarios {w.tax.retentionPct.toLocaleString("es-CL")} % este año y {w.tax.nextYearBhePct.toLocaleString("es-CL")} % el próximo (Ley 21.133).
          </CardDescription>
          <table className="mt-4 w-full text-left text-sm">
            <caption className="sr-only">Comparación de regímenes sobre el bruto del mes</caption>
            <thead><tr className="border-b border-koinonos-border"><th scope="col" className="py-2" /><th scope="col" className="py-2">Boleta de honorarios</th><th scope="col" className="py-2">Sociedad de profesionales</th></tr></thead>
            <tbody>
              <tr className="border-b border-koinonos-border"><th scope="row" className="py-2">Retención o PPM</th><td>{clp(c.bhe.retentionClp)} ({c.bhe.retentionPct} %)</td><td>{clp(c.society.ppmClp)} (PPM aprox. {c.society.ppmPct} %)</td></tr>
              <tr><th scope="row" className="py-2">Caja del mes</th><td>{clp(c.bhe.liquidClp)}</td><td>{clp(c.society.liquidClp)}</td></tr>
            </tbody>
          </table>
          <p className="mt-3 text-sm">
            Diferencia de caja mensual: {clp(c.monthlyCashDifferenceClp)}. El impuesto final se determina en la Operación Renta; la sociedad tiene además costos de contabilidad. Revisa tu caso con un contador.
          </p>
        </Card>

        <Card>
          <CardTitle>Pilar 3 · Bono de permanencia</CardTitle>
          <CardDescription>
            Fondo anual del {w.retentionBonus.poolPctOfEbitda} % del EBITDA, para quienes completan {w.retentionBonus.monthsRequired} meses continuos y obtienen
            un promedio de al menos {w.retentionBonus.minSpecialistAvg.toLocaleString("es-CL")} en la evaluación de pacientes, con {w.retentionBonus.ratingsRequired} encuestas válidas o más en el año.
          </CardDescription>
          <div className="mt-4"><Progress value={Math.min(w.retentionBonus.monthsContinuous, w.retentionBonus.monthsRequired)} max={w.retentionBonus.monthsRequired} label="Meses continuos" /></div>
          <div className="mt-3"><Progress value={Math.min(w.retentionBonus.ratingsCount, w.retentionBonus.ratingsRequired)} max={w.retentionBonus.ratingsRequired} label="Encuestas válidas este año" /></div>
          <p className="mt-2 text-sm">
            Promedio de tus pacientes: {w.retentionBonus.specialistAvg === null ? "aún sin encuestas" : w.retentionBonus.specialistAvg.toLocaleString("es-CL")}
            {w.retentionBonus.eligible ? " · Cumples los requisitos de este año." : ""}
          </p>
          {w.retentionBonus.referenceAmountClp && <p className="text-sm">Monto de referencia para tu profesión: {clp(w.retentionBonus.referenceAmountClp)} (lo fija el directorio según el EBITDA).</p>}
        </Card>

        <Card>
          <CardTitle>Pilar 4 · Escudo profesional</CardTitle>
          <ul className="mt-3 space-y-2">
            <li>Beca de formación: {clp(w.shield.scholarshipLeftClp)} disponibles de {clp(w.shield.scholarshipClpPerYear)} anuales.</li>
            <li>Subsidio de seguro de responsabilidad civil: {clp(w.shield.malpracticeSubsidyClpPerYear)} al año.</li>
            <li>
              {w.phantom.hasGrant ? (
                <>
                  Participación virtual: {w.phantom.poolSharePct.toLocaleString("es-CL")} % del pool · {w.phantom.vestedPct} % consolidado · {w.phantom.statusLabel}
                  <span className="block text-sm">
                    Anexo firmado el {fmtDate(w.phantom.annexSignedAt)} ({w.phantom.monthsSinceAnnex} meses).
                    {w.phantom.nextMilestoneMonths !== null && ` Próximo hito al mes ${w.phantom.nextMilestoneMonths}.`}
                    {w.phantom.eligibleForCurrentYear ? " Si sigues activo al 31 de diciembre, participas de la distribución de este ejercicio." : ""}
                  </span>
                </>
              ) : (
                <>Participación virtual: aún sin Anexo de Participación Virtual firmado.</>
              )}
              <span className="block text-sm">
                Cliff estricto: 0 % antes del mes {w.phantom.vestingMonths[0]}, {w.phantom.vestingPctAtMilestones[0]} % al mes {w.phantom.vestingMonths[0]} y {w.phantom.vestingPctAtMilestones[1]} % al mes {w.phantom.vestingMonths[1]}, contados desde la firma del Anexo (pool total del {w.phantom.poolPct} %).
                Para cobrar la distribución de un año debes estar activo al cierre del ejercicio.
              </span>
            </li>
          </ul>
        </Card>
      </div>

      <Card>
        <CardTitle>Últimos 12 meses</CardTitle>
        {w.months.length === 0 ? <CardDescription>Aún no hay prestaciones liquidadas.</CardDescription> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Liquidación por mes</caption>
              <thead><tr className="border-b border-koinonos-border"><th scope="col" className="py-2">Mes</th><th scope="col">Sesiones</th><th scope="col">Inasistencias</th><th scope="col">Bruto</th><th scope="col">Retención</th><th scope="col">Líquido</th></tr></thead>
              <tbody>
                {w.months.map((m) => (
                  <tr key={m.period} className="border-b border-koinonos-border">
                    <th scope="row" className="py-2 capitalize">{monthName(m.period)}</th><td>{m.sessions}</td><td>{m.noShows}</td><td>{clp(m.gross)}</td><td>{clp(m.retention)}</td><td className="font-semibold">{clp(m.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {w.recent.length > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer font-semibold">Detalle por prestación</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {w.recent.map((l) => (
                <li key={l.id}>{fmtDate(l.createdAt)} · boleta {clp(l.baseClp)} × {l.sharePct} % = {clp(l.gross)} − {clp(l.retention)} = <strong>{clp(l.net)}</strong>{l.isNoShow ? " · inasistencia" : ""}{l.accrualStatus === "HELD" ? " · retenida (cuota impaga)" : ""}</li>
              ))}
            </ul>
          </details>
        )}
      </Card>
    </div>
  );
}
