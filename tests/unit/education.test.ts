import { describe, expect, it } from "vitest";
import { monthlyInstallments, pricingKey, segmentFor } from "@/modules/education/domain/school";
import { alertLevel, cycleFromCourse, cycleSummary, ScreeningBatchInput, type ScreeningGroup } from "@/modules/education/domain/screening";
import { compliance, nextStep, OpenProtocolInput, stepStates } from "@/modules/education/domain/protocols";
import { cicoSummary, CicoPointsInput } from "@/modules/education/domain/cico";
import { pgJsonText, verifySepHash } from "@/modules/education/domain/sep";
import { createHash } from "node:crypto";

const g = (over: Partial<ScreeningGroup>): ScreeningGroup => ({
  groupLabel: "7.° básico A", cycle: "BASICA_2", mergedCourses: 1, respondents: 30,
  completeMentalHealth: 22, vulnerable: 4, symptomaticButContent: 2, troubled: 2, internalizingFlags: 3, ...over,
});

describe("colegio: segmento y tarifas", () => {
  it("menos de 300 estudiantes es Pequeño; 300 o más, Estándar", () => {
    expect(segmentFor(299)).toBe("SMALL");
    expect(segmentFor(300)).toBe("STANDARD");
    expect(() => segmentFor(0)).toThrow();
  });
  it("el Tramo 3 solo existe para colegios estándar y se factura en 10 cuotas", () => {
    expect(() => pricingKey("SMALL", 3)).toThrow();
    expect(pricingKey("STANDARD", 3)).toBe("T3_STANDARD");
    const m = monthlyInstallments("T2_SMALL");
    expect(m.specialistsExemptClp).toBe(241_200);
    expect(m.saasNetClp).toBe(135_000);
    expect(m.saasVatClp).toBe(25_650);
  });
});

describe("tamizaje Dual-Factor", () => {
  it("reconoce el ciclo desde el nombre del curso", () => {
    expect(cycleFromCourse("Kínder B")).toBe("PARVULARIA");
    expect(cycleFromCourse("NT2")).toBe("PARVULARIA");
    expect(cycleFromCourse("3.° básico A")).toBe("BASICA_1");
    expect(cycleFromCourse("7° Básico B")).toBe("BASICA_2");
    expect(cycleFromCourse("8vo basico")).toBe("BASICA_2");
    expect(cycleFromCourse("2° Medio A")).toBe("MEDIA");
    expect(cycleFromCourse("Taller de música")).toBeNull();
  });
  it("los cuatro grupos deben sumar el total y las alertas internalizantes no lo superan", () => {
    const base = { courseLabel: "7A", cycle: "BASICA_2" as const, respondents: 10, completeMentalHealth: 5, vulnerable: 2, symptomaticButContent: 2, troubled: 1, internalizingFlags: 2 };
    expect(ScreeningBatchInput.safeParse({ year: 2027, cut: 1, courses: [base] }).success).toBe(true);
    expect(ScreeningBatchInput.safeParse({ year: 2027, cut: 1, courses: [{ ...base, troubled: 2 }] }).success).toBe(false);
    expect(ScreeningBatchInput.safeParse({ year: 2027, cut: 1, courses: [{ ...base, internalizingFlags: 11 }] }).success).toBe(false);
    expect(ScreeningBatchInput.safeParse({ year: 2027, cut: 3, courses: [base] }).success).toBe(false);
  });
  it("clasifica la alerta del grupo con los umbrales configurados", () => {
    expect(alertLevel(g({}))).toBe("SIN_ALERTA");
    expect(alertLevel(g({ completeMentalHealth: 19, troubled: 5 }))).toBe("ALTA"); // 16,7 % complicados
    expect(alertLevel(g({ completeMentalHealth: 16, vulnerable: 10 }))).toBe("ALTA"); // 40 % complicados + vulnerables
    expect(alertLevel(g({ completeMentalHealth: 20, troubled: 4 }))).toBe("MEDIA"); // 13,3 %
    expect(alertLevel(g({ internalizingFlags: 5 }))).toBe("MEDIA"); // 16,7 % internalizante
  });
  it("resume por ciclo sumando grupos", () => {
    const s = cycleSummary([g({}), g({ groupLabel: "8.° básico A" }), g({ groupLabel: "1.° medio", cycle: "MEDIA" })]);
    expect(s.map((x) => x.cycle)).toEqual(["BASICA_2", "MEDIA"]);
    expect(s[0]!.respondents).toBe(60);
    expect(s[0]!.troubledPct).toBeCloseTo(6.7, 1);
  });
});

describe("protocolos con plazos 24 h / 48 h / 10 días", () => {
  const opened = new Date("2027-04-05T13:00:00Z");
  const h = (n: number) => new Date(opened.getTime() + n * 3_600_000);
  const c = { due24hAt: h(24), due48hAt: h(48), due10dAt: h(240), step24hDoneAt: null, step48hDoneAt: null, step10dDoneAt: null };

  it("no acepta RUT como código del estudiante ni en el resumen", () => {
    expect(OpenProtocolInput.safeParse({ protocol: "SUICIDAL_BEHAVIOR", studentRef: "12.345.678-5" }).success).toBe(false);
    expect(OpenProtocolInput.safeParse({ protocol: "SUICIDAL_BEHAVIOR", studentRef: "E-2027-041", summary: "rut 9876543-2" }).success).toBe(false);
    expect(OpenProtocolInput.safeParse({ protocol: "SUICIDAL_BEHAVIOR", studentRef: "E-2027-041" }).success).toBe(true);
    expect(OpenProtocolInput.safeParse({ protocol: "OTRO", studentRef: "E-1" }).success).toBe(false);
  });
  it("estado de cada paso: a tiempo, atrasado, pendiente o vencido", () => {
    expect(stepStates(c, h(10))).toEqual(["PENDIENTE", "PENDIENTE", "PENDIENTE"]);
    expect(stepStates(c, h(30))).toEqual(["VENCIDO", "PENDIENTE", "PENDIENTE"]);
    expect(stepStates({ ...c, step24hDoneAt: h(20), step48hDoneAt: h(50) }, h(60))).toEqual(["A_TIEMPO", "ATRASADO", "PENDIENTE"]);
  });
  it("próximo paso y cumplimiento agregado", () => {
    expect(nextStep(c)).toEqual({ step: 1, dueAt: h(24) });
    expect(nextStep({ ...c, step24hDoneAt: h(1), step48hDoneAt: h(2), step10dDoneAt: h(3) })).toBeNull();
    const r = compliance([{ ...c, step24hDoneAt: h(20), step48hDoneAt: h(50) }, c], h(60));
    expect(r).toMatchObject({ onTime: 1, late: 1, overdue: 2, pending: 2 });
    expect(r.onTimePct).toBe(25);
  });
});

describe("CICO Internalizante", () => {
  const days = (n: number, earned: number) =>
    Array.from({ length: n }, (_, i) => ({ day: `2027-04-${String(i + 1).padStart(2, "0")}`, pointsEarned: earned, pointsPossible: 10, checkedIn: true, checkedOut: i % 2 === 0 }));

  it("pide más registros antes de sugerir una decisión", () => {
    expect(cicoSummary(days(5, 9)).recommendation).toBe("REGISTRAR_MAS");
    expect(cicoSummary(days(15, 9)).recommendation).toBe("CONTINUAR");
  });
  it("tras la revisión sugiere retiro gradual o paso a Tramo 3", () => {
    expect(cicoSummary([...days(30, 9)]).recommendation).toBe("RETIRO_GRADUAL");
    expect(cicoSummary([...days(30, 6)]).recommendation).toBe("ESCALAR_TRAMO_3");
  });
  it("calcula promedio, días que cumplen la meta y tendencia", () => {
    const d = [...days(10, 5), ...days(10, 9).map((x, i) => ({ ...x, day: `2027-05-${String(i + 1).padStart(2, "0")}` }))];
    const s = cicoSummary(d, 80);
    expect(s.avgPct).toBe(70);
    expect(s.daysMeetingGoal).toBe(10);
    expect(s.trend).toBe("SUBE");
  });
  it("los puntos logrados no superan los posibles", () => {
    expect(CicoPointsInput.safeParse({ day: "2027-04-05", pointsEarned: 11, pointsPossible: 10 }).success).toBe(false);
  });
});

describe("carpeta SEP", () => {
  it("reproduce el texto de jsonb de PostgreSQL para verificar la huella", () => {
    const v = { mes: "2027-04", cico: { registros_diarios: 3 }, a: [1, "ñ"], formato: "koinonos.sep.v1" };
    expect(pgJsonText(v)).toBe('{"a": [1, "ñ"], "mes": "2027-04", "cico": {"registros_diarios": 3}, "formato": "koinonos.sep.v1"}');
    const sha = createHash("sha256").update(pgJsonText(v)).digest("hex");
    expect(verifySepHash(v, sha)).toBe(true);
    expect(verifySepHash({ ...v, mes: "2027-05" }, sha)).toBe(false);
  });
});
