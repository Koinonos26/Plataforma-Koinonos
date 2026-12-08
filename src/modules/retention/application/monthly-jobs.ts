/**
 * Procesos del ciclo mensual (contexto SYSTEM). Se dispara cada hora:
 *   POST /api/jobs/settlement-cycle
 * Cada paso es idempotente y la base valida que su hora ya llegó:
 *   1. Cierre del mes anterior (desde el último día a las 23:59).
 *   2. Vista previa del mes en curso (estado OPEN, montos aún no congelados).
 *   3. Aviso del día 2 a las 09:00: correo + aviso en el portal clínico.
 *   4. Nómina 1 (día 5 o hábil bancario siguiente) y Nómina 2 (día 10 o
 *      hábil bancario siguiente); lo pendiente queda ROLLED_OVER.
 * Y POST /api/jobs/craft-settle (cada hora): liquida las cuotas CRAFT pagadas.
 */
import type { Prisma } from "@/generated/prisma/client";
import { withSystemContext } from "@/lib/db/jobs";
import { defaultEmail } from "@/lib/notify/messenger";
import { specialistCompensation as sc } from "@/config/koinonos.config";
import { clp } from "@/shared/lib/format";
import { shareByLevel } from "../domain/wallet";
import { koinonosRut, monthLabel, retentionForPeriod } from "../domain/monthly";

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Primer día del mes (hora de Chile) desplazado `offset` meses: "2026-12-01". */
export function chilePeriod(now: Date, offset = 0): string {
  const [y, m] = now.toLocaleDateString("sv-SE", { timeZone: "America/Santiago" }).split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 10);
}

async function compute(tx: Prisma.TransactionClient, period: string, close: boolean): Promise<number> {
  const [r] = await tx.$queryRaw<{ n: number }[]>`
    SELECT clinical_core.settlement_compute(${period}::date, ${close},
      ${shareByLevel.BASE}::numeric, ${shareByLevel.SENIOR}::numeric, ${shareByLevel.LEADER}::numeric,
      ${retentionForPeriod(period, "BHE")}::numeric, ${sc.professionalSocietyRetentionPct}::numeric) AS n`;
  return r?.n ?? 0;
}

interface DueNotice { id: string; settlement_no: bigint; period: Date; email: string; display_name: string; status: string; notice_sent_at: Date | null }

function noticeText(m: {
  settlementNo: number; period: string; name: string; completed: number; noShow: number; group: number; total: number; tierPct: number;
  descuento: number; bruto: number; regime: string; retentionPct: number; retencion: number; liquido: number; glosa: string; window1End: Date; window2End: Date; id: string;
}) {
  const when = (d: Date) => d.toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "long", timeStyle: "short" });
  const doc = m.regime === "PROFESSIONAL_SOCIETY" ? "factura exenta" : "boleta de honorarios electrónica (BHE)";
  const lines = [
    `Hola ${m.name.split(/\s+/)[0] ?? ""}:`,
    "",
    `Tu liquidación N° ${m.settlementNo} de ${monthLabel(m.period)} está lista.`,
    "",
    `Atenciones realizadas: ${m.completed}`,
    `Inasistencias o cancelaciones con menos de 24 h: ${m.noShow}`,
    ...(m.group ? [`Cuotas de programas grupales: ${m.group}`] : []),
    `Total de atenciones recaudadas: ${clp(m.total)}`,
    `Descuento plataforma (${(100 - m.tierPct).toFixed(0)} %): ${clp(m.descuento)}`,
    `Monto bruto a emitir en tu ${doc}: ${clp(m.bruto)}`,
    `Retención SII (${m.retentionPct.toLocaleString("es-CL")} %): ${clp(m.retencion)}`,
    `Líquido a recibir: ${clp(m.liquido)}`,
    "",
    `Emite tu ${doc} a Koinonos SpA, RUT ${koinonosRut}, por ${clp(m.bruto)}, con esta glosa:`,
    m.glosa,
    "",
    `Súbela en ${appUrl()}/clinico/billetera/liquidaciones/${m.id} hasta el ${when(m.window1End)} para entrar en la Nómina 1 (día 5).`,
    `Si llega después, se paga en la Nómina 2 (hasta el día 10). Desde el ${when(m.window2End)} pasa a la Nómina 1 del mes siguiente.`,
  ];
  return lines.join("\n");
}

export async function runSettlementCycle(now = new Date()) {
  const prev = chilePeriod(now, -1);
  const current = chilePeriod(now, 0);
  const result = { closed: 0, preview: 0, notices: 0, emails: 0, emailFailures: 0, batches: [] as string[] };

  await withSystemContext(async (tx) => {
    const [cal] = await tx.$queryRaw<{ close_at: Date }[]>`SELECT close_at FROM clinical_core.settlement_calendar(${prev}::date)`;
    if (cal && now >= cal.close_at) result.closed = await compute(tx, prev, true);
    result.preview = await compute(tx, current, false);
  });

  const due = await withSystemContext((tx) => tx.$queryRaw<DueNotice[]>`SELECT * FROM clinical_core.settlements_due_notice()`);
  const email = defaultEmail();
  for (const d of due) {
    const data = await withSystemContext(async (tx) => {
      const m = await tx.monthlySettlement.findUnique({ where: { id: d.id } });
      const [c] = await tx.$queryRaw<{ window1_end: Date; window2_end: Date }[]>`SELECT window1_end, window2_end FROM clinical_core.settlement_calendar(${d.period}::date)`;
      if (!m || !c) return null;
      const period = m.period.toISOString().slice(0, 10);
      const text = noticeText({
        settlementNo: Number(m.settlementNo), period, name: d.display_name, completed: m.sessionsCompleted, noShow: m.sessionsNoShow,
        group: m.groupInstallments, total: Number(m.totalAtencionesClp), tierPct: Number(m.tierPct), descuento: Number(m.descuentoPlataformaClp),
        bruto: Number(m.montoBrutoBoletaClp), regime: m.taxRegime, retentionPct: Number(m.retentionPct), retencion: Number(m.retencionSiiClp),
        liquido: Number(m.liquidoAPagarClp), glosa: m.glosa ?? "", window1End: c.window1_end, window2End: c.window2_end, id: m.id,
      });
      const title = `Liquidación N° ${m.settlementNo}: emite tu boleta por ${clp(Number(m.montoBrutoBoletaClp))}`;
      if (d.status === "CLOSED") {
        await tx.$executeRaw`SELECT clinical_core.settlement_mark_notice(${d.id}::uuid, false, ${title}, ${text.slice(0, 1000)})`;
        result.notices += 1;
      }
      return { text, subject: `${title} (${monthLabel(period)})` };
    });
    if (!data) continue;
    try {
      await email.send({ to: d.email, subject: data.subject, text: data.text });
      await withSystemContext((tx) => tx.$executeRaw`SELECT clinical_core.settlement_mark_notice(${d.id}::uuid, true, '', '')`);
      result.emails += 1;
    } catch (e) {
      result.emailFailures += 1;
      await withSystemContext((tx) => tx.$executeRaw`
        INSERT INTO platform.ops_incidents (kind, ref_id, detail)
        VALUES ('EMAIL_FAILED', ${d.id}::uuid, ${`Aviso de liquidación N° ${d.settlement_no} no enviado: ${(e as Error).message}`.slice(0, 300)})`);
    }
  }

  // Nóminas: el período anterior y el previo a ese (por si el proceso no corrió algún día).
  for (const period of [chilePeriod(now, -2), prev]) {
    for (const batch of [1, 2]) {
      await withSystemContext(async (tx) => {
        const [c] = await tx.$queryRaw<{ batch1_on: Date; batch2_on: Date }[]>`SELECT batch1_on, batch2_on FROM clinical_core.settlement_calendar(${period}::date)`;
        const payOn = (batch === 1 ? c!.batch1_on : c!.batch2_on).toISOString().slice(0, 10);
        const today = now.toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });
        if (today < payOn) return;
        const exists = await tx.payoutBatch.findUnique({ where: { period_batchNo: { period: new Date(`${period}T00:00:00Z`), batchNo: batch } } });
        if (exists) return;
        await tx.$executeRaw`SELECT clinical_core.settlement_run_batch(${period}::date, ${batch}::int)`;
        result.batches.push(`${period}#${batch}`);
      });
    }
  }
  return result;
}

export async function runCraftSettle() {
  return withSystemContext(async (tx) => {
    const ids = await tx.$queryRaw<{ id: string }[]>`SELECT billing.craft_payments_to_settle() AS id`;
    for (const { id } of ids) {
      await tx.$executeRaw`SELECT billing.record_craft_settlement(${id}::uuid,
        ${shareByLevel.BASE}::numeric, ${shareByLevel.SENIOR}::numeric, ${shareByLevel.LEADER}::numeric,
        ${retentionForPeriod(chilePeriod(new Date()), "BHE")}::numeric, ${sc.professionalSocietyRetentionPct}::numeric)`;
    }
    return { settled: ids.length };
  });
}

export const monthlyJobs = {
  "settlement-cycle": () => runSettlementCycle(),
  "craft-settle": () => runCraftSettle(),
} as const;
