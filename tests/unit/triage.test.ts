import { describe, expect, it } from "vitest";
import { evaluateTriage, phq4Band, type TriageInput } from "@/modules/triage/domain/engine";
import { TRIAGE_ENGINE_VERSION } from "@/modules/triage/domain/questions";

type Answers = TriageInput["answers"];

function base(over: Partial<Answers> = {}): Answers {
  return {
    q1: "ADULT",
    q3: { suicidePlan48h: false, acutePsychosis: false },
    q4: { severeWithdrawal: false },
    q5: { vifOrProtectiveOrder: false, involvesMinor: false },
    q6: [0, 0, 0, 0],
    q7: 0,
    q8: "NONE",
    q9: "NONE",
    q10: { severe: false, types: [] },
    q11: { request: "NONE", wantsDirectChildPsychiatry: false },
    q12: 0,
    ...over,
  };
}

const run = (over: Partial<Answers> = {}, insurance: TriageInput["insurance"] = "FONASA") =>
  evaluateTriage({ answers: base(over), insurance });

describe("bloque B: bloqueo vital", () => {
  it.each([
    [{ q3: { suicidePlan48h: true, acutePsychosis: false } }, "SUICIDE_RISK_ACTIVE_PLAN"],
    [{ q3: { suicidePlan48h: false, acutePsychosis: true } }, "ACUTE_PSYCHOSIS"],
    [{ q4: { severeWithdrawal: true } }, "SEVERE_WITHDRAWAL"],
  ] as const)("corta la evaluación y bloquea el pago (%o)", (over, incident) => {
    const r = run({ ...over, q5: { vifOrProtectiveOrder: true, involvesMinor: true }, q9: "SEVERE" });
    expect(r.outcome).toBe("VITAL_BLOCK");
    expect(r.light).toBe("RED");
    expect(r.checkoutBlocked).toBe(true);
    expect(r.incidents).toEqual([incident]);
    expect(r.paths.d0).toBeNull();
    expect(r.paths.fonasa).toEqual([]);
    expect(r.paths.isapre).toEqual([]);
    expect(r.recommendedPlans).toEqual([]);
    expect(r.blockedPlans).toContain("D0");
    expect(r.messages).toEqual(["VITAL_CONTAINMENT"]);
    expect(r.emergencyLines.length).toBeGreaterThan(0);
    // Los bloques posteriores no se evalúan.
    expect(r.firedRules.some((f) => f.startsWith("B2:") || f.startsWith("D:"))).toBe(false);
  });

  it("registra varios incidentes vitales simultáneos", () => {
    const r = run({ q3: { suicidePlan48h: true, acutePsychosis: true }, q4: { severeWithdrawal: true } });
    expect(r.incidents).toEqual(["SUICIDE_RISK_ACTIVE_PLAN", "ACUTE_PSYCHOSIS", "SEVERE_WITHDRAWAL"]);
  });
});

describe("bloque B2: VIF", () => {
  it("bloquea S4, recomienda S2 y D2 y sube el semáforo a naranjo", () => {
    const r = run({ q1: "COUPLE_FAMILY", q5: { vifOrProtectiveOrder: true, involvesMinor: false } });
    expect(r.outcome).toBe("VIF_PROTECTED_ROUTE");
    expect(r.blockedPlans).toContain("S4");
    expect(r.paths.isapre).not.toContain("S4");
    expect(r.recommendedPlans.slice(0, 2)).toEqual(["S2", "D2"]);
    expect(r.light).toBe("ORANGE");
    expect(r.incidents).toEqual(["VIF_ACTIVE"]);
    expect(r.messages).not.toContain("ART175_INTERNAL_ALERT");
  });

  it("activa la alerta Art. 175 CPP si hay un NNA involucrado", () => {
    const r = run({ q5: { vifOrProtectiveOrder: true, involvesMinor: true } });
    expect(r.incidents).toEqual(["VIF_ACTIVE", "CHILD_PROTECTION_ART175"]);
    expect(r.messages).toContain("ART175_INTERNAL_ALERT");
  });

  it("activa la alerta Art. 175 CPP cuando el consultante es menor de edad", () => {
    const r = run({ q1: "MINOR_UNDER_18", q5: { vifOrProtectiveOrder: true, involvesMinor: false } });
    expect(r.incidents).toContain("CHILD_PROTECTION_ART175");
  });

  it("sin VIF, pareja/familia prefiere S4", () => {
    const r = run({ q1: "COUPLE_FAMILY" });
    expect(r.recommendedPlans[0]).toBe("S4");
    expect(r.blockedPlans).not.toContain("S4");
  });
});

describe("bloque C: PHQ-4, impacto funcional y fármacos", () => {
  it.each([
    [0, "normal"],
    [2, "normal"],
    [3, "mild"],
    [5, "mild"],
    [6, "moderate"],
    [8, "moderate"],
    [9, "severe"],
    [12, "severe"],
  ] as const)("PHQ-4 %i → %s", (score, band) => {
    expect(phq4Band(score)).toBe(band);
  });

  it("mapea la banda al semáforo y separa ansiedad y depresión", () => {
    const r = run({ q6: [2, 1, 3, 0] });
    expect(r.phq4Score).toBe(6);
    expect(r.anxietyScore).toBe(3);
    expect(r.depressionScore).toBe(3);
    expect(r.phq4Band).toBe("moderate");
    expect(r.light).toBe("ORANGE");
  });

  it("impacto funcional ≥ 2 sube el semáforo un nivel, con techo en rojo", () => {
    expect(run({ q6: [1, 1, 0, 0], q7: 2 }).light).toBe("YELLOW");
    expect(run({ q6: [1, 1, 0, 0], q7: 1 }).light).toBe("GREEN");
    expect(run({ q6: [3, 3, 3, 3], q7: 3 }).light).toBe("RED");
  });

  it("verde recomienda D1 primero; moderado/severo recomienda S2", () => {
    expect(run().recommendedPlans[0]).toBe("D1");
    expect(run({ q6: [3, 3, 3, 0] }).recommendedPlans[0]).toBe("S2");
  });

  it("fármacos actuales priorizan planes con psiquiatría", () => {
    const r = run({ q8: "CURRENT" });
    expect(r.messages).toContain("MEDICATION_PSYCHIATRY");
    expect(r.recommendedPlans[0]).toBe("D2");
  });
});

describe("bloque D: adicciones y conductas compulsivas", () => {
  it.each([
    [{ q9: "SEVERE" as const }, "D:substances_severe_S6"],
    [{ q10: { severe: true, types: ["GAMBLING" as const] } }, "D:compulsive_severe_S6"],
  ])("fuerza S6 y bloquea el resto de los planes pagados (%o)", (over, rule) => {
    const r = run(over);
    expect(r.outcome).toBe("ADDICTION_S6");
    expect(r.recommendedPlans).toEqual(["S6"]);
    expect(r.paths.fonasa).toEqual([]);
    expect(r.paths.isapre).toEqual(["S6"]);
    for (const p of ["FONASA", "S1", "S3", "S2", "S4", "S5", "D1", "D2"] as const) expect(r.blockedPlans).toContain(p);
    expect(r.blockedPlans).not.toContain("S6");
    expect(r.paths.d0).toBe("D0");
    expect(r.light).toBe("ORANGE");
    expect(r.firedRules).toContain(rule);
  });

  it("con VIF y adicción conserva el resultado VIF, pero solo ofrece S6", () => {
    const r = run({ q5: { vifOrProtectiveOrder: true, involvesMinor: false }, q9: "SEVERE" });
    expect(r.outcome).toBe("VIF_PROTECTED_ROUTE");
    expect(r.recommendedPlans).toEqual(["S6"]);
  });

  it("consumo leve solo deja un aviso de vigilancia", () => {
    const r = run({ q9: "MILD" });
    expect(r.outcome).toBe("STANDARD");
    expect(r.messages).toContain("SUBSTANCE_MILD_WATCH");
    expect(r.blockedPlans).toEqual([]);
  });
});

describe("bloque E: psicometría y ruta MEV", () => {
  it("una solicitud de psicometría recomienda S5 primero", () => {
    const r = run({ q11: { request: "TDAH", wantsDirectChildPsychiatry: false } });
    expect(r.outcome).toBe("PSYCHOMETRY_S5");
    expect(r.recommendedPlans[0]).toBe("S5");
    expect(r.messages).toContain("PSYCHOMETRY_FIRST");
  });

  it("psiquiatría infantil directa se explica y deriva a psicodiagnóstico", () => {
    const r = run({ q1: "MINOR_UNDER_18", q11: { request: "NONE", wantsDirectChildPsychiatry: true } });
    expect(r.outcome).toBe("PSYCHOMETRY_S5");
    expect(r.messages).toContain("CHILD_PSYCHIATRY_EDUCATIONAL");
    expect(r.recommendedPlans[0]).toBe("S5");
  });

  it("psiquiatría infantil no aplica a consultantes adultos", () => {
    const r = run({ q11: { request: "NONE", wantsDirectChildPsychiatry: true } });
    expect(r.messages).not.toContain("CHILD_PSYCHIATRY_EDUCATIONAL");
  });

  it("con adicción, la psicometría no desplaza a S6", () => {
    const r = run({ q9: "SEVERE", q11: { request: "TEA", wantsDirectChildPsychiatry: false } });
    expect(r.recommendedPlans).toEqual(["S6"]);
  });

  it("sueño/metabólico ≥ 2 activa la ruta MEV y prefiere S3", () => {
    const r = run({ q12: 2 });
    expect(r.messages).toContain("MEV_FOCUS");
    expect(r.recommendedPlans[0]).toBe("S3");
  });
});

describe("Dos Caminos y trazabilidad", () => {
  it("D0 se ofrece siempre que no haya bloqueo vital", () => {
    for (const over of [{}, { q9: "SEVERE" as const }, { q5: { vifOrProtectiveOrder: true, involvesMinor: true } }]) {
      expect(run(over).paths.d0).toBe("D0");
    }
  });

  it.each([
    ["FONASA", "fonasa"],
    ["ISAPRE", "isapre"],
    ["NONE", "both"],
    ["OTHER", "both"],
  ] as const)("previsión %s destaca el camino %s", (insurance, h) => {
    expect(run({}, insurance).paths.highlighted).toBe(h);
  });

  it("el camino Isapre sigue el orden de recomendación", () => {
    const r = run({ q6: [3, 3, 3, 0] });
    expect(r.paths.isapre.slice(0, r.recommendedPlans.length)).toEqual(r.recommendedPlans.filter((p) => p !== "FONASA"));
    expect(r.paths.isapre).not.toContain("FONASA");
  });

  it("un código escolar agrega el mensaje de derivación", () => {
    expect(run({ q2: "col-2026" }).messages).toContain("SCHOOL_REFERRAL");
  });

  it("rechaza respuestas fuera de rango", () => {
    expect(() => run({ q7: 4 as 3 })).toThrow();
    expect(() => run({ q2: "x" })).toThrow();
  });

  it("es determinista y versiona el motor", () => {
    const input = base({ q6: [2, 2, 1, 1], q7: 2, q8: "CURRENT", q12: 3 });
    const a = evaluateTriage({ answers: input, insurance: "ISAPRE" });
    const b = evaluateTriage({ answers: structuredClone(input), insurance: "ISAPRE" });
    expect(a).toEqual(b);
    expect(a.engineVersion).toBe(TRIAGE_ENGINE_VERSION);
  });
});
