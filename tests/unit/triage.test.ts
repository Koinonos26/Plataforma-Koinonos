import { describe, expect, it } from "vitest";
import {
  AdultAnswers, evaluateTriage, MinorAnswers, phq4Band, pscLight, scoreAuditC, scoreCrafft, scorePsc17,
  type TriageAnswersInput, type TriageInput,
} from "@/modules/triage/domain/engine";
import { asqItems, phq4Items, psc17Items, psc17yItems, TRIAGE_ENGINE_VERSION } from "@/modules/triage/domain/questions";
import { messageCopy } from "@/modules/triage/domain/messages";
import { triage as cfg } from "@/config/koinonos.config";

type Adult = Extract<TriageAnswersInput, { phq4: unknown }>;
type Minor = Extract<TriageAnswersInput, { age: number }>;

const noAsq = { wishDead: false, betterOffDead: false, thoughtsLastWeek: false, pastAttempt: false };

function adult(over: Partial<Adult> = {}): Adult {
  return {
    q1: "ADULT",
    phq4: [0, 0, 0, 0],
    asq: noAsq,
    psychosis: false,
    withdrawal: false,
    violence: "NO",
    protectiveOrder: "NO",
    audit: { frequency: 0 },
    drugs: "NONE",
    compulsive: [],
    sleepMetabolic: 0,
    medication: "NONE",
    psychometry: "NONE",
    ...over,
  };
}

function minor(over: Partial<Minor> = {}): Minor {
  return {
    q1: "MINOR_UNDER_18",
    age: 8,
    psc17: Array(17).fill(0),
    selfHarmReport: "NO",
    violence: "NO",
    bullying: "NO",
    psychometry: "NONE",
    medication: "NONE",
    sleep: 0,
    ...over,
  };
}

const run = (answers: TriageAnswersInput, insurance: TriageInput["insurance"] = "FONASA") => evaluateTriage({ answers, insurance });

describe("cuestionario adulto: largo", () => {
  it("tiene 19 preguntas base y 23 con todas las condicionales", () => {
    // 1.1 + PHQ-4 (4) + ASQ 1–4 (4) + 4.6–4.9 (4) + AUDIT-C 1 + drogas + conductas + sueño + fármacos + evaluación
    const base = 1 + phq4Items.length + Object.keys(asqItems).length + 4 + 1 + 1 + 1 + 1 + 1 + 1;
    expect(base).toBe(cfg.itemCount);
    // + ítem funcional, pregunta de agudeza del ASQ, AUDIT-C 2 y 3
    expect(base + 4).toBe(cfg.maxItemCount);
    expect(psc17Items).toHaveLength(17);
    expect(psc17yItems).toHaveLength(17);
  });

  it("versión del motor", () => {
    expect(run(adult()).engineVersion).toBe(TRIAGE_ENGINE_VERSION);
    expect(TRIAGE_ENGINE_VERSION).toBe("triage-2.0.0");
  });

  it("exige las preguntas condicionales cuando corresponden", () => {
    expect(AdultAnswers.safeParse(adult({ phq4: [1, 0, 0, 0] })).success).toBe(false);
    expect(AdultAnswers.safeParse(adult({ phq4: [1, 0, 0, 0], functional: 0 })).success).toBe(true);
    expect(AdultAnswers.safeParse(adult({ asq: { ...noAsq, wishDead: true } })).success).toBe(false);
    expect(AdultAnswers.safeParse(adult({ audit: { frequency: 2 } })).success).toBe(false);
  });
});

describe("bloqueo vital (cortocircuito)", () => {
  it.each([
    [{ asq: { ...noAsq, thoughtsLastWeek: true, acuteNow: true } }, "SUICIDE_RISK_ACTIVE_PLAN"],
    [{ psychosis: true }, "ACUTE_PSYCHOSIS"],
    [{ withdrawal: true }, "SEVERE_WITHDRAWAL"],
  ] as const)("corta la evaluación y bloquea el pago (%o)", (over, incident) => {
    const r = run(adult({ ...over, violence: "YES", audit: { frequency: 4, quantity: 4, binge: 4 } }));
    expect(r.outcome).toBe("VITAL_BLOCK");
    expect(r.light).toBe("RED");
    expect(r.checkoutBlocked).toBe(true);
    expect(r.incidents).toEqual([incident]);
    expect(r.paths).toMatchObject({ d0: null, fonasa: [], isapre: [] });
    expect(r.messages).toEqual(["VITAL_CONTAINMENT"]);
    expect(r.emergencyLines.length).toBeGreaterThan(0);
    expect(r.firedRules.some((f) => f.startsWith("B2:") || f.startsWith("D:"))).toBe(false);
  });

  it("ASQ agudo del adolescente también bloquea", () => {
    const r = run(minor({ age: 14, youth: { assent: true, asq: { ...noAsq, wishDead: true, acuteNow: true } } }));
    expect(r.outcome).toBe("VITAL_BLOCK");
    expect(r.phq4Score).toBeNull();
  });
});

describe("revisión de seguridad (ASQ positivo no agudo)", () => {
  it("bloquea el pago en línea, registra incidente y sigue evaluando", () => {
    const r = run(adult({ asq: { ...noAsq, pastAttempt: true, acuteNow: false }, violence: "YES" }));
    expect(r.outcome).toBe("SAFETY_REVIEW");
    expect(r.checkoutBlocked).toBe(true);
    expect(r.incidents).toEqual(["SUICIDE_RISK_NON_ACUTE", "VIF_ACTIVE"]);
    expect(r.messages[0]).toBe("SAFETY_REVIEW");
    expect(r.light).toBe("ORANGE");
    expect(r.emergencyLines.length).toBeGreaterThan(0);
    expect(r.blockedPlans).toContain("S4");
  });

  it("autolesión informada por el cuidador activa la revisión", () => {
    const r = run(minor({ selfHarmReport: "YES" }));
    expect(r.outcome).toBe("SAFETY_REVIEW");
    expect(r.incidents).toContain("SUICIDE_RISK_NON_ACUTE");
  });
});

describe("violencia y medida cautelar", () => {
  it("ruta protegida sin S4; Art. 175 si hay un NNA", () => {
    const r = run(adult({ q1: "COUPLE_FAMILY", violence: "YES", violenceInvolvesMinor: true }));
    expect(r.outcome).toBe("VIF_PROTECTED_ROUTE");
    expect(r.paths.isapre).not.toContain("S4");
    expect(r.recommendedPlans.slice(0, 2)).toEqual(["S2", "D2"]);
    expect(r.incidents).toEqual(["VIF_ACTIVE", "CHILD_PROTECTION_ART175"]);
  });

  it("la medida cautelar sola también protege; 'prefiero no responder' no bloquea", () => {
    expect(run(adult({ protectiveOrder: "YES" })).blockedPlans).toContain("S4");
    const r = run(adult({ q1: "COUPLE_FAMILY", violence: "DECLINE" }));
    expect(r.blockedPlans).not.toContain("S4");
    expect(r.recommendedPlans[0]).toBe("S4");
    expect(r.firedRules).toContain("B2:violence_declined");
  });

  it("violencia hacia el NNA informada por el cuidador → Art. 175", () => {
    const r = run(minor({ violence: "YES" }));
    expect(r.incidents).toEqual(["VIF_ACTIVE", "CHILD_PROTECTION_ART175"]);
  });
});

describe("PHQ-4 y funcionamiento", () => {
  it.each([[0, "normal"], [2, "normal"], [3, "mild"], [5, "mild"], [6, "moderate"], [8, "moderate"], [9, "severe"], [12, "severe"]] as const)(
    "banda de %i = %s", (score, band) => expect(phq4Band(score)).toBe(band),
  );

  it("separa GAD-2 y PHQ-2 y el ítem funcional sube el semáforo", () => {
    const r = run(adult({ phq4: [2, 1, 0, 0], functional: 2 }));
    expect([r.anxietyScore, r.depressionScore, r.phq4Score]).toEqual([3, 0, 3]);
    expect(r.light).toBe("ORANGE");
    expect(r.firedRules).toContain("C:gad2_positive");
  });
});

describe("AUDIT-C, drogas y conductas", () => {
  it("puntaje AUDIT-C y corte 4 para todas las personas", () => {
    expect(scoreAuditC({ frequency: 0 })).toBe(0);
    expect(scoreAuditC({ frequency: 2, quantity: 1, binge: 0 })).toBe(3);
    expect(run(adult({ audit: { frequency: 2, quantity: 1, binge: 0 } })).outcome).toBe("STANDARD");
    const r = run(adult({ audit: { frequency: 2, quantity: 1, binge: 1 } }));
    expect(r.scores.auditC).toBe(4);
    expect(r.outcome).toBe("ADDICTION_S6");
    expect(r.recommendedPlans[0]).toBe("S6");
    expect(r.messages).toContain("ALCOHOL_RISK");
    // Ya no se bloquean los demás planes ni el camino Fonasa.
    expect(r.paths.fonasa).toEqual(["FONASA"]);
  });

  it("pérdida de control de una conducta → Programa Libertad; drogas → conversación", () => {
    const r = run(adult({ compulsive: ["GAMBLING"], drugs: "ANY" }));
    expect(r.recommendedPlans[0]).toBe("S6");
    expect(r.messages).toEqual(expect.arrayContaining(["ADDICTION_PROGRAM", "SUBSTANCE_MILD_WATCH"]));
  });
});

describe("evaluación, fármacos y salud física", () => {
  it("TEA/TDAH → S5; sueño o metabólico → MEV; fármacos actuales → psiquiatría", () => {
    const r = run(adult({ psychometry: "TDAH", sleepMetabolic: 3, medication: "CURRENT" }), "ISAPRE");
    expect(r.outcome).toBe("PSYCHOMETRY_S5");
    expect(r.recommendedPlans[0]).toBe("S5");
    expect(r.messages).toEqual(expect.arrayContaining(["PSYCHOMETRY_FIRST", "MEV_FOCUS", "MEDICATION_PSYCHIATRY"]));
    expect(r.paths.highlighted).toBe("isapre");
  });
});

describe("ruta infantojuvenil", () => {
  it("PSC-17: subescalas y cortes publicados", () => {
    const items = [1, 1, 1, 1, 1, 2, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    const p = scorePsc17(items, cfg.psc17);
    expect(p).toMatchObject({ internalizing: 5, attention: 7, externalizing: 0, total: 12 });
    expect(p.positive).toEqual(["internalizing", "attention"]);
    expect(pscLight(p)).toBe("ORANGE");
  });

  it("PSC positivo sugiere evaluación; impacto alto sube el semáforo", () => {
    const psc17 = [2, 2, 1, 0, 0, ...Array(12).fill(0)];
    const r = run(minor({ psc17, pscImpact: 3 }));
    expect(r.scores.psc17?.positive).toEqual(["internalizing"]);
    expect(r.light).toBe("ORANGE");
    expect(r.messages).toContain("CHILD_EVALUATION");
  });

  it("menores de 4 años no responden PSC-17", () => {
    expect(MinorAnswers.safeParse(minor({ age: 3, psc17: undefined })).success).toBe(true);
    expect(MinorAnswers.safeParse(minor({ age: 5, psc17: undefined })).success).toBe(false);
    expect(run(minor({ age: 2, psc17: undefined })).messages).toContain("UNDER_FOUR");
  });

  it("desde 10 años sin parte propia queda pendiente el ASQ; antes de 10 no se acepta", () => {
    expect(run(minor({ age: 11 })).messages).toContain("YOUTH_PART_PENDING");
    expect(MinorAnswers.safeParse(minor({ age: 9, youth: { assent: true, asq: noAsq } })).success).toBe(false);
  });

  it("CRAFFT 2.1: sin consumo solo cuenta CAR; 2 o más = riesgo alto", () => {
    expect(scoreCrafft({ alcoholDays: 0, cannabisDays: 0, otherDays: 0, car: true, relax: true })).toBe(1);
    const crafft = { alcoholDays: 5, cannabisDays: 0, otherDays: 0, car: false, relax: true, alone: true, forget: false, friends: false, trouble: false };
    expect(scoreCrafft(crafft)).toBe(2);
    const r = run(minor({ age: 15, youth: { assent: true, asq: noAsq, psc17y: Array(17).fill(0), crafft } }));
    expect(r.scores.crafft).toBe(2);
    expect(r.outcome).toBe("ADDICTION_S6");
    expect(r.recommendedPlans.slice(0, 2)).toEqual(["S6", "D2"]);
    expect(r.messages).toContain("YOUTH_SUBSTANCE_HIGH");
  });

  it("psiquiatría directa infantojuvenil → psicodiagnóstico primero; acoso → mensaje", () => {
    const r = run(minor({ wantsDirectChildPsychiatry: true, bullying: "YES" }));
    expect(r.recommendedPlans[0]).toBe("S5");
    expect(r.messages).toEqual(expect.arrayContaining(["CHILD_PSYCHIATRY_EDUCATIONAL", "BULLYING_SUPPORT"]));
  });
});

describe("textos", () => {
  it("cada mensaje del motor tiene título y texto", () => {
    for (const m of Object.values(messageCopy)) {
      expect(m.title.length).toBeGreaterThan(5);
      expect(m.text).not.toMatch(/—/);
    }
  });
});
