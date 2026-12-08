/**
 * Reglas del colegio: segmento por matrícula y tramo de tarifa anual.
 * El segmento también lo fija la base (trigger school_segment) para que no
 * dependa de quien escribe.
 */
import { education } from "@/config/koinonos.config";

export type SchoolSegment = "SMALL" | "STANDARD";

export const segmentLabel: Record<SchoolSegment, string> = {
  SMALL: `Pequeño (menos de ${education.segmentThresholdStudents} estudiantes)`,
  STANDARD: `Estándar (${education.segmentThresholdStudents} o más estudiantes)`,
};

export function segmentFor(studentCount: number): SchoolSegment {
  if (!Number.isInteger(studentCount) || studentCount <= 0) throw new RangeError("La matrícula debe ser un entero positivo");
  return studentCount < education.segmentThresholdStudents ? "SMALL" : "STANDARD";
}

/** Tramo de tarifa: Tramo 3 solo existe en colegios estándar. */
export function pricingKey(segment: SchoolSegment, tier: 2 | 3): keyof typeof education.annualPricingClp {
  if (tier === 3) {
    if (segment === "SMALL") throw new RangeError("El Tramo 3 no se ofrece a colegios pequeños");
    return "T3_STANDARD";
  }
  return segment === "SMALL" ? "T2_SMALL" : "T2_STANDARD";
}

/** Cuota mensual (10 al año) por componente: especialistas exento y licencia SaaS afecta. */
export function monthlyInstallments(key: keyof typeof education.annualPricingClp) {
  const p = education.annualPricingClp[key];
  const n = education.billingInstallmentsPerYear;
  return {
    specialistsExemptClp: Math.round(p.specialistsExempt / n),
    saasNetClp: Math.round(p.saasAffect / n),
    saasVatClp: Math.round((p.saasAffect / n) * 0.19),
  };
}
