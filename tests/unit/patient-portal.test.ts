import { describe, expect, it } from "vitest";
import { d0CreditWindow, formatClp, quotePlan, splitInstallments } from "@/modules/patient-portal/domain/quote";
import { bat12Mean, buildCamino, caminoMessage, detectEarlyWarnings, scoreRom, validateItems } from "@/modules/patient-portal/domain/rom";
import { checkInDateAllowed, HabitCheckIn, summarizeHabits, todayInChile, type HabitDay } from "@/modules/patient-portal/domain/habits";
import { arcopDueDate, ArcopRequestInput, initialArcopStatus } from "@/modules/patient-portal/domain/arcop";

const DAY = 24 * 60 * 60 * 1000;

describe("cotizador Dos Caminos con abono D0", () => {
  const d0Date = new Date("2026-12-01T15:00:00Z");

  it("abona los $39.000 dentro de 14 días y recalcula las cuotas sobre el neto", () => {
    const q = quotePlan("S2", { d0: { date: d0Date, alreadyCredited: false }, now: new Date(d0Date.getTime() + 10 * DAY) });
    expect(q.d0.reason).toBe("OK");
    expect(q.d0CreditClp).toBe(39_000);
    expect(q.netPriceClp).toBe(510_000 - 39_000);
    expect(q.installments).toHaveLength(3);
    expect(q.installments.reduce((a, b) => a + b, 0)).toBe(q.netPriceClp);
    expect(q.d0.expiresAt).toEqual(d0CreditWindow(d0Date));
  });

  it("el día 14 exacto aún abona; después vence", () => {
    const at14 = quotePlan("D1", { d0: { date: d0Date, alreadyCredited: false }, now: new Date(d0Date.getTime() + 14 * DAY) });
    expect(at14.d0.reason).toBe("OK");
    const late = quotePlan("D1", { d0: { date: d0Date, alreadyCredited: false }, now: new Date(d0Date.getTime() + 14 * DAY + 1) });
    expect(late.d0.reason).toBe("EXPIRED");
    expect(late.d0CreditClp).toBe(0);
    expect(late.netPriceClp).toBe(140_000);
  });

  it("no abona dos veces ni a la propia D0", () => {
    expect(quotePlan("S1", { d0: { date: d0Date, alreadyCredited: true }, now: d0Date }).d0.reason).toBe("ALREADY_CREDITED");
    const d0 = quotePlan("D0", { d0: { date: d0Date, alreadyCredited: false }, now: d0Date });
    expect(d0.d0.reason).toBe("IS_D0");
    expect(d0.netPriceClp).toBe(39_000);
    expect(quotePlan("S1").d0.reason).toBe("NO_D0");
  });

  it("los montos cumplen net = lista − descuento − abono", () => {
    const q = quotePlan("S3", { d0: { date: d0Date, alreadyCredited: false }, now: d0Date });
    expect(q.listPriceClp - q.discountClp - q.d0CreditClp).toBe(q.netPriceClp);
    expect(q.netPriceClp).toBeGreaterThanOrEqual(0);
  });

  it("splitInstallments: la última cuota absorbe el resto", () => {
    expect(splitInstallments(100, 3)).toEqual([33, 33, 34]);
    expect(splitInstallments(0, 2)).toEqual([0, 0]);
    expect(() => splitInstallments(10.5, 2)).toThrow();
    expect(() => splitInstallments(100, 0)).toThrow();
  });

  it("formatea en pesos chilenos", () => {
    expect(formatClp(1234567)).toBe("$1.234.567");
  });
});

describe("ROM: puntuación y alerta temprana", () => {
  const cfg = { worseningDeltaPoints: 4, evaluatedAtSession: 5, phq9Item9Threshold: 1 };

  it("puntúa PHQ-9 con bandas y expone el ítem 9", () => {
    const s = scoreRom("PHQ9", [2, 2, 2, 2, 2, 1, 1, 0, 1]);
    expect(s.total).toBe(13);
    expect(s.band).toBe("moderada");
    expect(s.item9).toBe(1);
  });

  it.each([
    [4, "mínima"],
    [9, "leve"],
    [14, "moderada"],
    [15, "severa"],
  ] as const)("GAD-7 total %i → %s", (total, band) => {
    const items = Array.from({ length: 7 }, (_, i) => (i < total % 7 ? 1 : 0) + Math.floor(total / 7));
    expect(scoreRom("GAD7", items).band).toBe(band);
  });

  it("BAT-12 informa promedios por subescala y no aplica cortes", () => {
    const s = scoreRom("BAT12", [5, 5, 5, 1, 1, 1, 3, 3, 3, 2, 2, 2]);
    expect(s.band).toBeNull();
    expect(s.subscales).toEqual({ exhaustion: 5, mentalDistance: 1, cognitive: 3, emotional: 2 });
    expect(bat12Mean(s.total)).toBe(2.8);
  });

  it("rechaza cantidades y valores fuera de rango", () => {
    expect(() => validateItems("PHQ9", [0, 0, 0])).toThrow();
    expect(() => validateItems("BAT12", Array(12).fill(0))).toThrow();
    expect(() => validateItems("GAD7", [0, 0, 0, 0, 0, 0, 1.5])).toThrow();
  });

  it("alerta siempre con ítem 9 ≥ 1", () => {
    const score = scoreRom("PHQ9", [0, 0, 0, 0, 0, 0, 0, 0, 1]);
    const w = detectEarlyWarnings({ instrument: "PHQ9", sessionNumber: 2, score, baselineTotal: null, config: cfg });
    expect(w.map((x) => x.reason)).toEqual(["PHQ9_ITEM9_POSITIVE"]);
  });

  it("alerta por empeoramiento ≥ 4 puntos solo en la sesión 5", () => {
    const score = scoreRom("GAD7", [2, 2, 2, 2, 1, 1, 0]);
    const at5 = detectEarlyWarnings({ instrument: "GAD7", sessionNumber: 5, score, baselineTotal: 6, config: cfg });
    expect(at5).toEqual([{ reason: "WORSENING_DELTA", instrument: "GAD7", baseline: 6, current: 10 }]);
    expect(detectEarlyWarnings({ instrument: "GAD7", sessionNumber: 4, score, baselineTotal: 6, config: cfg })).toEqual([]);
    expect(detectEarlyWarnings({ instrument: "GAD7", sessionNumber: 5, score, baselineTotal: 7, config: cfg })).toEqual([]);
  });

  it("BAT-12 no dispara alertas de deterioro", () => {
    const score = scoreRom("BAT12", Array(12).fill(5));
    expect(detectEarlyWarnings({ instrument: "BAT12", sessionNumber: 5, score, baselineTotal: 12, config: cfg })).toEqual([]);
  });

  it("Mi Camino ordena por sesión y calcula el cambio", () => {
    const series = buildCamino([
      { instrument: "PHQ9", sessionNumber: 5, totalScore: 8 },
      { instrument: "PHQ9", sessionNumber: 1, totalScore: 14 },
      { instrument: "GAD7", sessionNumber: 1, totalScore: 10 },
      { instrument: "GAD7", sessionNumber: 5, totalScore: null },
    ]);
    const phq = series.find((s) => s.instrument === "PHQ9")!;
    expect(phq.points.map((p) => p.session)).toEqual([1, 5]);
    expect(phq.change).toBe(-6);
    expect(series.find((s) => s.instrument === "GAD7")!.change).toBeNull();
    expect(caminoMessage(series)).toMatch(/menos malestar/);
    expect(caminoMessage(buildCamino([]))).toMatch(/segunda medición/);
  });
});

describe("Bitácora MEV", () => {
  const now = new Date("2026-12-07T15:00:00Z"); // 12:00 en Santiago (UTC-3)

  it("usa la fecha local de Chile", () => {
    expect(todayInChile(now)).toBe("2026-12-07");
    expect(todayInChile(new Date("2026-12-08T02:00:00Z"))).toBe("2026-12-07");
  });

  it("acepta hoy y hasta 7 días atrás, nunca fechas futuras", () => {
    expect(checkInDateAllowed("2026-12-07", now)).toBe(true);
    expect(checkInDateAllowed("2026-11-30", now)).toBe(true);
    expect(checkInDateAllowed("2026-11-29", now)).toBe(false);
    expect(checkInDateAllowed("2026-12-08", now)).toBe(false);
  });

  it("exige al menos un hábito y valida rangos", () => {
    const empty = { logDate: "2026-12-07", sleepHours: null, morningSunlight: null, screensCutoff: null, vegetableServings: null, legumeServings: null, movementMinutes: null };
    expect(HabitCheckIn.safeParse(empty).success).toBe(false);
    expect(HabitCheckIn.safeParse({ ...empty, sleepHours: 7.5 }).success).toBe(true);
    expect(HabitCheckIn.safeParse({ ...empty, sleepHours: 7.3 }).success).toBe(false);
    expect(HabitCheckIn.safeParse({ ...empty, movementMinutes: 601 }).success).toBe(false);
  });

  it("resume promedios y racha", () => {
    const day = (logDate: string, o: Partial<HabitDay> = {}): HabitDay => ({
      logDate, sleepHours: null, morningSunlight: null, screensCutoff: null, vegetableServings: null, legumeServings: null, movementMinutes: null, ...o,
    });
    const s = summarizeHabits(
      [
        day("2026-12-06", { sleepHours: 7, morningSunlight: true, movementMinutes: 30 }),
        day("2026-12-05", { sleepHours: 8, morningSunlight: false, movementMinutes: 20 }),
        day("2026-12-03", { vegetableServings: 3 }),
      ],
      now,
    );
    expect(s.avgSleepHours).toBe(7.5);
    expect(s.sunlightDays).toBe(1);
    expect(s.totalMovementMinutes).toBe(50);
    expect(s.avgVegetableServings).toBe(3);
    expect(s.avgLegumeServings).toBeNull();
    expect(s.streak).toBe(2); // sin registro hoy: cuenta desde ayer
  });
});

describe("Portal ARCOP", () => {
  const retention = new Date("2041-01-01T00:00:00Z");
  const now = new Date("2026-12-07T12:00:00Z");

  it("rechaza la supresión de datos clínicos durante la custodia", () => {
    const r = initialArcopStatus(ArcopRequestInput.parse({ kind: "CANCELLATION", scope: "CLINICAL" }), retention, now);
    expect(r.status).toBe("REJECTED_LEGAL_RETENTION");
    expect(r.responseNote).toContain("2041-01-01");
  });

  it("deja en revisión la supresión administrativa y las demás solicitudes", () => {
    expect(initialArcopStatus(ArcopRequestInput.parse({ kind: "CANCELLATION" }), retention, now).status).toBe("RECEIVED");
    expect(initialArcopStatus(ArcopRequestInput.parse({ kind: "ACCESS" }), retention, now).status).toBe("RECEIVED");
    expect(initialArcopStatus(ArcopRequestInput.parse({ kind: "CANCELLATION", scope: "CLINICAL" }), new Date("2020-01-01"), now).status).toBe("RECEIVED");
  });

  it("la rectificación exige detalle", () => {
    expect(ArcopRequestInput.safeParse({ kind: "RECTIFICATION" }).success).toBe(false);
    expect(ArcopRequestInput.safeParse({ kind: "RECTIFICATION", detail: "Mi teléfono cambió" }).success).toBe(true);
  });

  it("calcula el plazo de respuesta", () => {
    expect(arcopDueDate(now, 30).toISOString()).toBe("2027-01-06T12:00:00.000Z");
  });
});

describe("presentación de precios (diseño de decisión ético)", () => {
  it("precio por sesión, ahorro y días restantes salen de la cotización real", async () => {
    const { quotePlan, pricePerSessionClp, totalSavingsClp, daysLeft } = await import("@/modules/patient-portal/domain/quote");
    const now = new Date("2026-12-08T12:00:00Z");
    const q = quotePlan("S2", { d0: { date: new Date("2026-12-01T12:00:00Z"), alreadyCredited: false }, now });
    expect(q.installments.reduce((a, b) => a + b, 0)).toBe(q.netPriceClp);
    expect(pricePerSessionClp(q)).toBe(Math.round(q.netPriceClp / q.sessions));
    expect(totalSavingsClp(q)).toBe(q.discountClp + q.d0CreditClp);
    expect(q.listPriceClp - totalSavingsClp(q)).toBe(q.netPriceClp);
    expect(daysLeft(q.d0.expiresAt!, now)).toBe(7);
    expect(daysLeft(new Date("2026-12-01T00:00:00Z"), now)).toBe(0);
  });
});
