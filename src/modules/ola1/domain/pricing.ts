/**
 * Precios de la Ola 1. Las cifras viven en koinonos.config.ts (ola1); aquí
 * solo se derivan y concilian. La UF se convierte con el valor del día al
 * facturar; `ufReferenceClp` sirve para cotizaciones.
 */
import { ola1, sessionListPriceClp } from "@/config/koinonos.config";

export const ufToClp = (uf: number, ufValue: number = ola1.ufReferenceClp): number => Math.round(uf * ufValue);

/** Valor de la bolsa institucional a precio lista con el descuento institucional. */
export function institutionalBagValue(composition: Partial<Record<"PSYCHOTHERAPY" | "PSYCHIATRY" | "MEV_INDIVIDUAL", number>> = ola1.institutionalBag.defaultComposition) {
  const list =
    (composition.PSYCHOTHERAPY ?? 0) * sessionListPriceClp.PSYCHOTHERAPY +
    (composition.PSYCHIATRY ?? 0) * sessionListPriceClp.PSYCHIATRY +
    (composition.MEV_INDIVIDUAL ?? 0) * sessionListPriceClp.MEV_INDIVIDUAL;
  const discounted = Math.round(list * (1 - ola1.institutionalBag.discountPct / 100));
  return { list, discounted, discount: list - discounted };
}

/** Desglose del Plan Base: la plataforma es el saldo sobre la bolsa descontada. */
export function planBaseBreakdown() {
  const bag = institutionalBagValue();
  return { annual: ola1.institutionalContracts.planBaseAnnualClp, bag: bag.discounted, platform: ola1.institutionalContracts.planBaseAnnualClp - bag.discounted };
}

/** Combo = Plan Base + 8 casos RTW + retainer anual de crisis. */
export function comboBreakdown(ufValue: number = ola1.ufReferenceClp) {
  const rtw = ola1.institutionalContracts.comboRtwCases * ola1.returnToWorkOms.priceClpPerCase;
  const retainer = ufToClp(ola1.crisisGrief.retainerUfPerYear, ufValue);
  return { planBase: ola1.institutionalContracts.planBaseAnnualClp, rtw, retainer, total: ola1.institutionalContracts.planBaseAnnualClp + rtw + retainer };
}

/** Cuotas iguales redondeadas hacia abajo; la última absorbe el resto. */
export function installments(totalClp: number, n: number): number[] {
  const base = Math.floor(totalClp / n);
  const out = Array.from({ length: n }, () => base);
  out[n - 1] = totalClp - base * (n - 1);
  return out;
}

export const formatUf = (uf: number): string => `${uf.toLocaleString("es-CL", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} UF`;
