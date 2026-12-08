import { describe, expect, it } from "vitest";
import { comboBreakdown, installments, institutionalBagValue, planBaseBreakdown, ufToClp } from "@/modules/ola1/domain/pricing";
import { CrisisRequestInput, rtwProgress, rtwSchedule, slaState } from "@/modules/ola1/domain/programs";

describe("Ola 1 · precios conciliados con la propuesta UnACh/CALA", () => {
  it("bolsa 120 + 12 + 10 con 15 % de descuento", () => {
    expect(institutionalBagValue()).toEqual({ list: 7_800_000, discounted: 6_630_000, discount: 1_170_000 });
    expect(planBaseBreakdown()).toEqual({ annual: 10_230_000, bag: 6_630_000, platform: 3_600_000 });
    expect(installments(10_230_000, 12)).toEqual(Array(12).fill(852_500));
  });
  it("UF de referencia: 25 UF y 60 UF; Combo $15.947.031", () => {
    expect(ufToClp(25)).toBe(1_037_031);
    expect(ufToClp(60)).toBe(2_488_874);
    expect(comboBreakdown()).toEqual({ planBase: 10_230_000, rtw: 4_680_000, retainer: 1_037_031, total: 15_947_031 });
    const cuotas = installments(15_947_031, 12);
    expect(cuotas[0]).toBe(1_328_919);
    expect(cuotas.reduce((a, b) => a + b, 0)).toBe(15_947_031);
  });
});

describe("Ola 1 · Retorno al Trabajo", () => {
  it("el calendario coincide con el de la base", () => {
    const s = rtwSchedule("2027-04-05");
    expect(s).toHaveLength(11);
    expect(s.find((m) => m.kind === "READINESS")!.dueOn).toBe("2027-04-11");
    expect(s.filter((m) => m.kind === "PSYCHOTHERAPY").map((m) => m.dueOn)).toEqual(["2027-04-18", "2027-04-25", "2027-05-02", "2027-05-09", "2027-05-16", "2027-05-23"]);
    expect(s.filter((m) => m.kind === "TRIPARTITE").map((m) => m.dueOn)).toEqual(["2027-04-25", "2027-05-23"]);
    expect(s.find((m) => m.kind === "FOLLOWUP_30")!.dueOn).toBe("2027-06-29");
    expect(s.find((m) => m.kind === "FOLLOWUP_60")!.dueOn).toBe("2027-07-29");
  });
  it("avance y atrasos", () => {
    const ms = rtwSchedule("2027-04-05").map((m, i) => ({ ...m, doneOn: i < 2 ? m.dueOn : null }));
    const p = rtwProgress(ms, "2027-04-26");
    expect(p.coreDone).toBe(2);
    expect(p.coreTotal).toBe(9);
    expect(p.next).toMatchObject({ kind: "PSYCHOTHERAPY", seq: 2 });
    expect(p.overdue).toBe(2); // psicoterapia 2 y tripartita 1 vencieron el 25
  });
});

describe("Ola 1 · Crisis y Duelo", () => {
  it("estado del SLA", () => {
    const due = new Date("2027-03-22T18:00:00Z");
    expect(slaState(due, new Date("2027-03-22T10:00:00Z"))).toBe("CUMPLIDO");
    expect(slaState(due, new Date("2027-03-23T10:00:00Z"))).toBe("INCUMPLIDO");
    expect(slaState(due, null, new Date("2027-03-22T12:00:00Z"))).toBe("EN_PLAZO");
    expect(slaState(due, null, new Date("2027-03-23T12:00:00Z"))).toBe("VENCIDO");
  });
  it("la solicitud no admite RUT", () => {
    expect(CrisisRequestInput.safeParse({ organizationId: crypto.randomUUID(), kind: "BRIEF_CONTAINMENT", eventType: "OTRO", summary: "Afecta al funcionario 12.345.678-5." }).success).toBe(false);
  });
});
