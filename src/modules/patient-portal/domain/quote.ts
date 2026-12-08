/**
 * Cotizador "Dos Caminos" con abono de la Puerta D0.
 *
 * Regla D0: los $39.000 de la sesión exploratoria se abonan al 100 % a
 * cualquier plan contratado dentro de 14 días desde la sesión D0. El abono
 * reduce el precio neto y las cuotas se recalculan sobre el neto (la última
 * cuota absorbe el redondeo, igual que installmentAmounts()).
 *
 * Los montos cumplen la restricción care_plan_amounts de la base:
 *   net = list - discount - d0Credit, net >= 0.
 */
import {
  d0Policy,
  listPriceClp,
  plans,
  sessionCount,
  boletasTotalClp,
  discountPct,
  type PlanCode,
} from "@/config/koinonos.config";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface D0Status {
  /** Fecha de la sesión D0 realizada (o de su pago si aún no se realiza). */
  date: Date;
  /** true si ese abono ya se usó en otro plan. */
  alreadyCredited: boolean;
}

export interface PlanQuote {
  plan: PlanCode;
  name: string;
  sessions: number;
  listPriceClp: number;
  discountClp: number;
  discountPct: number;
  priceClp: number;
  d0CreditClp: number;
  netPriceClp: number;
  installments: number[];
  validityDays: number;
  /** Suma de boletas exentas reembolsables (sin abono D0, que tiene su propia boleta). */
  reimbursableBoletasClp: number;
  d0: { eligible: boolean; expiresAt: Date | null; reason: "NO_D0" | "EXPIRED" | "ALREADY_CREDITED" | "IS_D0" | "OK" };
}

export function d0CreditWindow(d0Date: Date): Date {
  return new Date(d0Date.getTime() + d0Policy.creditWindowDays * DAY_MS);
}

/** Divide un monto en n cuotas enteras; la última absorbe el resto. */
export function splitInstallments(totalClp: number, n: number): number[] {
  if (!Number.isInteger(totalClp) || totalClp < 0) throw new Error("Monto inválido");
  if (!Number.isInteger(n) || n < 1) throw new Error("Número de cuotas inválido");
  const base = Math.floor(totalClp / n);
  const out = Array.from({ length: n }, () => base);
  out[n - 1] = totalClp - base * (n - 1);
  return out;
}

export function quotePlan(plan: PlanCode, opts: { d0?: D0Status | null; now?: Date } = {}): PlanQuote {
  const p = plans[plan];
  const now = opts.now ?? new Date();
  const list = listPriceClp(plan);
  const discount = list - p.priceClp;

  let d0Credit = 0;
  let d0: PlanQuote["d0"];
  if (plan === "D0") {
    d0 = { eligible: false, expiresAt: null, reason: "IS_D0" };
  } else if (!opts.d0) {
    d0 = { eligible: false, expiresAt: null, reason: "NO_D0" };
  } else {
    const expiresAt = d0CreditWindow(opts.d0.date);
    if (opts.d0.alreadyCredited) d0 = { eligible: false, expiresAt, reason: "ALREADY_CREDITED" };
    else if (now.getTime() > expiresAt.getTime()) d0 = { eligible: false, expiresAt, reason: "EXPIRED" };
    else {
      d0Credit = Math.min(d0Policy.creditAmountClp, p.priceClp);
      d0 = { eligible: true, expiresAt, reason: "OK" };
    }
  }

  const net = p.priceClp - d0Credit;
  return {
    plan,
    name: p.name,
    sessions: sessionCount(plan),
    listPriceClp: list,
    discountClp: discount,
    discountPct: discountPct(plan),
    priceClp: p.priceClp,
    d0CreditClp: d0Credit,
    netPriceClp: net,
    installments: splitInstallments(net, p.installments),
    validityDays: p.validityDays,
    reimbursableBoletasClp: boletasTotalClp(plan),
    d0,
  };
}

/** Formato CLP chileno: $1.234.567 */
export function formatClp(v: number): string {
  return `$${Math.round(v).toLocaleString("es-CL")}`;
}

/**
 * Cifras de presentación para la página de planes (diseño de decisión ético):
 * precio por sesión, ahorro en pesos frente a pagar cada sesión a valor lista
 * y días que quedan del abono D0. Solo derivan de la cotización real; no
 * agregan descuentos ni plazos que no existan.
 */
export function pricePerSessionClp(q: Pick<PlanQuote, "netPriceClp" | "sessions">): number {
  return q.sessions > 0 ? Math.round(q.netPriceClp / q.sessions) : q.netPriceClp;
}

/** Ahorro total en pesos: descuento sobre lista + abono D0. */
export function totalSavingsClp(q: Pick<PlanQuote, "discountClp" | "d0CreditClp">): number {
  return Math.max(0, q.discountClp) + Math.max(0, q.d0CreditClp);
}

/** Días calendario completos que quedan hasta el vencimiento (0 si ya venció). */
export function daysLeft(expiresAt: Date, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS));
}
