import { describe, expect, it } from "vitest";
import cfg, { installmentAmounts, plans, ringFencingOverflowSlots } from "../../src/config/koinonos.config";

describe("koinonos.config", () => {
  it("las cuotas suman exactamente el precio del plan", () => {
    for (const code of Object.keys(plans) as (keyof typeof plans)[]) {
      const parts = installmentAmounts(code);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(plans[code].priceClp);
      expect(parts).toHaveLength(plans[code].installments);
    }
  });

  it("reproduce las cuotas publicadas (Fonasa 3 × $103.333 y S1 3 × $161.500)", () => {
    expect(installmentAmounts("FONASA").slice(0, 2)).toEqual([103_333, 103_333]);
    expect(installmentAmounts("S1")).toEqual([161_500, 161_500, 161_500]);
  });

  it("el ring-fencing suma 40 y abre la válvula en 34 cupos", () => {
    const p = cfg.ringFencingPsychiatryIJ.partitions;
    expect(p.SCHOOL_T3 + p.INTERNAL_REF + p.FOLLOWUP).toBe(40);
    expect(ringFencingOverflowSlots).toBe(34);
  });

  it("la Escalera de Mérito es 65 → 68 → 70", () => {
    expect(cfg.specialistCompensation.meritLadder.map((l) => l.sharePct)).toEqual([65, 68, 70]);
  });

  it("S6 fuerza MEV individual y S5 exige 4 sesiones de psicometría", () => {
    expect(plans.S6.mevIndividualOnly).toBe(true);
    expect(plans.S5.requiresPsychometrySessionsBeforePsychiatry).toBe(4);
  });

  it("el k-anonimato no baja de 5 y la ficha se conserva 15 años", () => {
    expect(cfg.privacy.kAnonymityMin).toBeGreaterThanOrEqual(5);
    expect(cfg.privacy.clinicalRecordRetentionYears).toBe(15);
  });

  it("IDOK-42 suma 42 ítems", () => {
    expect(cfg.idok42.blocks.reduce((a, b) => a + b.items, 0)).toBe(42);
  });
});

import { getFlags, invalidateFlagCache, mergeFlags } from "../../src/config/feature-flags";

describe("feature flags", () => {
  it("la base sobrescribe el valor por defecto e ignora llaves desconocidas", () => {
    const f = mergeFlags([{ key: "ola1.crisis_grief", enabled: true }, { key: "no.existe", enabled: true }]);
    expect(f["ola1.crisis_grief"]).toBe(true);
    expect(f["core.triage"]).toBe(true);
    expect("no.existe" in f).toBe(false);
  });

  it("usa caché durante 30 segundos", async () => {
    invalidateFlagCache();
    let calls = 0;
    const load = async () => { calls++; return []; };
    await getFlags(load, 0);
    await getFlags(load, 10_000);
    await getFlags(load, 31_000);
    expect(calls).toBe(2);
  });
});

import { sessionListPriceClp, education } from "../../src/config/koinonos.config";

describe("cifras incorporadas desde los archivos de Koinonos", () => {
  it("el valor de lista por sesión reproduce el pago Senior del dossier (68 %, 12,5 % dcto.)", () => {
    const senior = (list: number) => Math.round(list * 0.875 * 0.68);
    expect(senior(sessionListPriceClp.PSYCHOTHERAPY)).toBe(29_750);
    expect(senior(sessionListPriceClp.PSYCHIATRY)).toBe(59_500);
    expect(senior(sessionListPriceClp.MEV_INDIVIDUAL)).toBe(35_700);
  });

  it("los 12 colegios del flujo de caja suman $4.554.000 exento y $2.258.400 SaaS al mes", () => {
    const p = education.annualPricingClp;
    const mix = { T2_SMALL: 4, T2_STANDARD: 6, T3_STANDARD: 2 } as const;
    const sum = (k: "specialistsExempt" | "saasAffect") =>
      (Object.keys(mix) as (keyof typeof mix)[]).reduce((a, t) => a + p[t][k] * mix[t], 0) / education.billingInstallmentsPerYear;
    expect(sum("specialistsExempt")).toBe(4_554_000);
    expect(sum("saasAffect")).toBe(2_258_400);
  });

});

import {
  boletasTotalClp,
  discountPct,
  listPriceClp,
  paidCreditCount,
  sessionCount,
} from "../../src/config/koinonos.config";

/**
 * Tabla maestra del catálogo V2 enviada por Rodrigo (07-12-2026).
 * Cada fila: [código, sesiones, valor lista, % dcto., precio, cuotas exactas].
 */
const masterTable = [
  ["D0", 1, 50_000, 22.0, 39_000, [39_000]],
  ["D1", 3, 160_000, 12.5, 140_000, [140_000]],
  ["D2", 3, 200_000, 10.0, 180_000, [180_000]],
  ["FONASA", 8, 420_000, 26.2, 310_000, [103_333, 103_333, 103_334]],
  ["S1", 11, 570_000, 15.0, 484_500, [161_500, 161_500, 161_500]],
  ["S2", 10, 600_000, 15.0, 510_000, [170_000, 170_000, 170_000]],
  ["S3", 11, 520_000, 15.0, 442_000, [147_333, 147_333, 147_334]],
  ["S4", 8, 410_000, 12.0, 360_800, [180_400, 180_400]],
  ["S5", 5, 300_000, 10.0, 270_000, [270_000]],
  ["S6", 10, 620_000, 15.0, 527_000, [175_666, 175_666, 175_668]],
] as const;

describe("catálogo clínico V2: conciliación al peso", () => {
  it.each(masterTable)("%s: sesiones, valor lista, descuento, precio y cuotas", (code, sessions, list, pct, price, cuotas) => {
    expect(sessionCount(code)).toBe(sessions);
    expect(listPriceClp(code)).toBe(list);
    expect(discountPct(code)).toBe(pct);
    expect(plans[code].priceClp).toBe(price);
    expect(installmentAmounts(code)).toEqual([...cuotas]);
  });

  it.each(masterTable.map((r) => r[0]))("%s: la suma de boletas exentas es igual al precio", (code) => {
    expect(boletasTotalClp(code)).toBe(plans[code].priceClp);
  });

  it("S1 y S3 cobran 10 créditos y ejecutan 11 instancias clínicas", () => {
    expect([paidCreditCount("S1"), sessionCount("S1")]).toEqual([10, 11]);
    expect([paidCreditCount("S3"), sessionCount("S3")]).toEqual([10, 11]);
  });

  it("S1 y S3: la alternativa de 2 MEV individuales también suma exacto", () => {
    expect(boletasTotalClp("S1", true)).toBe(484_500);
    expect(boletasTotalClp("S3", true)).toBe(442_000);
  });

  it("boletas publicadas por especialidad", () => {
    expect(plans.D1.boletaUnitClp).toEqual({ PSYCHOTHERAPY: 43_750, MEV_INDIVIDUAL: 52_500 });
    expect(plans.S4.boletaUnitClp).toEqual({ COUPLE_THERAPY: 44_000, MEV_INDIVIDUAL: 52_800 });
    expect(plans.FONASA.boletaUnitClp).toEqual({ PSYCHOTHERAPY: 42_500, MEV_GROUP_SMA: 27_500 });
  });

  it("S6 es 100% individual: sin SMA", () => {
    expect("MEV_GROUP_SMA" in plans.S6.composition).toBe(false);
    expect(plans.S6.mevIndividualOnly).toBe(true);
  });

  it("todos los planes tienen composición, por lo que todos se pueden contratar en línea", () => {
    for (const p of Object.values(plans)) expect(Object.keys(p.composition).length).toBeGreaterThan(0);
  });

  it("vigencias de uso", () => {
    expect([plans.D1.validityDays, plans.D2.validityDays, plans.S5.validityDays, plans.S2.validityDays]).toEqual([45, 45, 60, 120]);
  });
});
