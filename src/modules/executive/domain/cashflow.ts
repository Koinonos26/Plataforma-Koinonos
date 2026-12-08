/**
 * Proyección de flujo de caja a 6 meses (regla pura, sin base de datos).
 *
 * Supuestos, todos visibles en el panel:
 * - Entradas: cuotas por cobrar de cada mes (billing.payments PENDING/FAILED).
 * - Pago a profesionales: (1 − participación de la plataforma) de lo cobrado,
 *   pagado el mes siguiente. De ese bruto, la retención BHE del año va al SII
 *   en el F29 del mes siguiente y el líquido va al profesional.
 * - PPM: tasa Pro Pyme sobre los ingresos del mes, en el F29 siguiente.
 * - Reserva IDPC: tasa Pro Pyme sobre el margen bruto de la plataforma. Es
 *   una cota superior, porque no descuenta gastos de operación.
 * - El primer mes suma además el F29 ya calculado (borrador) y las
 *   liquidaciones pendientes de pago.
 */
export interface CashFlowInput {
  /** Meses "YYYY-MM" con lo esperado por cobrar. */
  receivables: { month: string; clp: number }[];
  startMonth: string;
  months?: number;
  /** Participación de la plataforma sobre lo cobrado (0–100). */
  platformSharePct: number;
  ppmPct: number;
  idpcPct: number;
  bheRetentionPctByYear: Record<number, number>;
  /** F29 en borrador a pagar el primer mes. */
  pendingF29Clp: number;
  /** Liquidaciones ya calculadas y no pagadas. */
  pendingPayoutsClp: number;
}

export interface CashFlowRow {
  month: string;
  inflowClp: number;
  payoutsNetClp: number;
  bheRetentionClp: number;
  ppmClp: number;
  f29OtherClp: number;
  idpcReserveClp: number;
  netClp: number;
  cumulativeClp: number;
}

export function addMonths(ym: string, k: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

export function retentionPctFor(year: number, table: Record<number, number>): number {
  if (table[year] !== undefined) return table[year]!;
  const years = Object.keys(table).map(Number).sort((a, b) => a - b);
  if (years.length === 0) return 0;
  return year < years[0]! ? table[years[0]!]! : table[years[years.length - 1]!]!;
}

export function projectCashFlow(i: CashFlowInput): CashFlowRow[] {
  const n = i.months ?? 6;
  const byMonth = new Map(i.receivables.map((r) => [r.month, r.clp]));
  // Lo atrasado (meses anteriores al inicio) se suma al primer mes.
  const overdue = i.receivables.filter((r) => r.month < i.startMonth).reduce((a, r) => a + r.clp, 0);
  const share = Math.min(100, Math.max(0, i.platformSharePct)) / 100;
  const rows: CashFlowRow[] = [];
  let cumulative = 0;
  let prevInflow = 0;
  for (let k = 0; k < n; k++) {
    const month = addMonths(i.startMonth, k);
    const inflow = (byMonth.get(month) ?? 0) + (k === 0 ? overdue : 0);
    // Pagos y F29 de este mes corresponden a lo cobrado el mes anterior.
    const year = Number(addMonths(month, -1).slice(0, 4));
    const grossPayout = Math.round(prevInflow * (1 - share));
    const retention = Math.round((grossPayout * retentionPctFor(year, i.bheRetentionPctByYear)) / 100);
    const payoutsNet = grossPayout - retention + (k === 0 ? i.pendingPayoutsClp : 0);
    const ppm = Math.round((prevInflow * i.ppmPct) / 100);
    const f29Other = k === 0 ? i.pendingF29Clp : 0;
    const idpc = Math.round((inflow * share * i.idpcPct) / 100);
    const net = inflow - payoutsNet - retention - ppm - f29Other - idpc;
    cumulative += net;
    rows.push({ month, inflowClp: inflow, payoutsNetClp: payoutsNet, bheRetentionClp: retention, ppmClp: ppm, f29OtherClp: f29Other, idpcReserveClp: idpc, netClp: net, cumulativeClp: cumulative });
    prevInflow = inflow;
  }
  return rows;
}

/** Churn PAT en %: planes que agotaron reintentos sobre la base del mes. */
export function churnPct(base: number, churned: number): number | null {
  return base > 0 ? Math.round((1000 * churned) / base) / 10 : null;
}
