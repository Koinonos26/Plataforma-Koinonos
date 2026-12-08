import { describe, expect, it } from "vitest";
import {
  AvailabilityInput, availableSlots, canStart, nextTurn, noShowAvailableAt, patientCancelOutcome, smaViability, turnRemainingSeconds, type Block,
} from "@/modules/scheduling/domain/agenda";
import {
  bheRetentionPct, boletaForSession, cycleClosurePct, meritProgress, monthsBetween, phantomDistributionEligible, phantomPosition, phantomVestingPct,
  retentionBonusProgress, settle, taxComparator,
} from "@/modules/retention/domain/wallet";
import { AudioFallbackMonitor, isBadSample, joinWindow, preflightVerdict } from "@/modules/telemedicine/domain/quality";

const H = 3_600_000;
const now = new Date("2026-12-07T12:00:00Z");
const at = (h: number) => new Date(now.getTime() + h * H);

describe("agenda: horas reservables", () => {
  const block: Block = { startsAt: at(24), endsAt: at(28), modality: "ONLINE", serviceKinds: ["PSYCHOTHERAPY", "PSYCHIATRY"] };

  it("divide el bloque según la duración de la prestación", () => {
    const slots = availableSlots([block], [], "PSYCHOTHERAPY", now);
    expect(slots).toHaveLength(4); // 4 h / 50 min
    expect(slots[0]!.startsAt).toEqual(at(24));
    expect(slots[1]!.startsAt).toEqual(new Date(at(24).getTime() + 50 * 60_000));
  });

  it("ignora bloques que no ofrecen la prestación", () => {
    expect(availableSlots([block], [], "PSYCHIATRY_IJ", now)).toEqual([]);
  });

  it("quita horas ocupadas y las anteriores a la anticipación mínima", () => {
    const busy = [{ startsAt: at(24), endsAt: new Date(at(24).getTime() + 40 * 60_000) }];
    expect(availableSlots([block], busy, "PSYCHIATRY", now)[0]!.startsAt).toEqual(new Date(at(24).getTime() + 40 * 60_000));
    const soon: Block = { ...block, startsAt: at(1), endsAt: at(3) };
    expect(availableSlots([soon], [], "PSYCHIATRY", now).every((s) => s.startsAt >= at(2))).toBe(true);
  });

  it("respeta el horizonte de reserva", () => {
    const far: Block = { ...block, startsAt: at(24 * 40), endsAt: at(24 * 40 + 2) };
    expect(availableSlots([far], [], "PSYCHOTHERAPY", now)).toEqual([]);
  });

  it("valida bloques de disponibilidad", () => {
    expect(() => AvailabilityInput.parse({ startsAt: at(2).toISOString(), endsAt: at(1).toISOString(), modality: "ONLINE", serviceKinds: ["PSYCHOTHERAPY"] })).toThrow();
    expect(() => AvailabilityInput.parse({ startsAt: at(0).toISOString(), endsAt: at(15).toISOString(), modality: "ONLINE", serviceKinds: ["PSYCHOTHERAPY"] })).toThrow();
    expect(() => AvailabilityInput.parse({ startsAt: at(0).toISOString(), endsAt: at(2).toISOString(), modality: "SMA_GROUP", serviceKinds: ["PSYCHOTHERAPY"] })).toThrow();
  });
});

describe("agenda: cancelación, inasistencia y SMA", () => {
  it("cancelar con menos de 24 h cuenta como inasistencia", () => {
    expect(patientCancelOutcome(at(24), now)).toBe("CANCELLED_BY_PATIENT");
    expect(patientCancelOutcome(at(23.9), now)).toBe("CANCELLED_LATE");
  });

  it("la inasistencia se marca tras 15 minutos de espera", () => {
    expect(noShowAvailableAt(now)).toEqual(new Date(now.getTime() + 15 * 60_000));
  });

  it("el profesional puede iniciar hasta 15 min antes y hasta el término", () => {
    expect(canStart(at(0.25), at(1), now)).toBe(true);
    expect(canStart(at(0.5), at(1), now)).toBe(false);
    expect(canStart(at(-2), at(-1), now)).toBe(false);
  });

  it("el turno SMA dura 4 minutos y pasa al siguiente sin turno", () => {
    const t = { patientId: "a", turnStartedAt: new Date(now.getTime() - 60_000), turnEndedAt: null, attended: true };
    expect(turnRemainingSeconds(t, now)).toBe(180);
    expect(turnRemainingSeconds({ ...t, turnStartedAt: new Date(now.getTime() - 300_000) }, now)).toBe(-60);
    expect(turnRemainingSeconds({ ...t, turnEndedAt: now }, now)).toBeNull();
    expect(nextTurn([t, { patientId: "b", turnStartedAt: null, turnEndedAt: null, attended: false }, { patientId: "c", turnStartedAt: null, turnEndedAt: null, attended: null }])).toBe("c");
  });

  it("la SMA requiere entre 6 y 8 pacientes", () => {
    expect(smaViability(5)).toBe("BELOW_MIN");
    expect(smaViability(6)).toBe("OK");
    expect(smaViability(8)).toBe("FULL");
  });
});

describe("billetera del especialista", () => {
  it("retención BHE según el calendario de la Ley 21.133", () => {
    expect(bheRetentionPct(2026)).toBe(15.25);
    expect(bheRetentionPct(2027)).toBe(16);
    expect(bheRetentionPct(2030)).toBe(17);
    expect(bheRetentionPct(2020)).toBe(15.25);
  });

  it("liquida 65/68/70 % con o sin retención", () => {
    expect(settle(100_000, "BASE", "BHE", 2027)).toEqual({ sharePct: 65, retentionPct: 16, gross: 65_000, retention: 10_400, net: 54_600 });
    expect(settle(100_000, "SENIOR", "PROFESSIONAL_SOCIETY", 2027)).toMatchObject({ gross: 68_000, retention: 0, net: 68_000 });
    expect(settle(100_000, "LEADER", "BHE", 2026).gross).toBe(70_000);
  });

  it("base de honorarios = boleta íntegra, sin descontar pasarela (regla aprobada)", () => {
    expect(boletaForSession("D1", "PSYCHOTHERAPY")).toBe(43_750);
    // Ejemplos del acuerdo: psicoterapia S1 $42.500, psiquiatría $85.000, MEV $51.000.
    expect(boletaForSession("S1", "PSYCHOTHERAPY")).toBe(42_500);
    expect(settle(boletaForSession("S1", "PSYCHOTHERAPY"), "BASE", "PROFESSIONAL_SOCIETY", 2027).gross).toBe(Math.round(42_500 * 0.65));
    expect(boletaForSession("D1", "PSYCHIATRY_IJ")).toBe(0);
    expect(boletaForSession("NO_EXISTE", "PSYCHOTHERAPY")).toBe(0);
  });

  it("compara BHE con Sociedad de Profesionales", () => {
    const c = taxComparator(1_000_000, 2027);
    expect(c.bhe.retentionClp).toBe(160_000);
    expect(c.society.ppmClp).toBe(10_000);
    expect(c.monthlyCashDifferenceClp).toBe(150_000);
  });

  it("explica qué falta para subir de peldaño", () => {
    expect(meritProgress({ level: "BASE", monthsActive: 4, cycleClosurePct: 90 })).toEqual({ next: "SENIOR", eligible: true, missing: [] });
    expect(meritProgress({ level: "BASE", monthsActive: 2, cycleClosurePct: null }).missing).toHaveLength(2);
    expect(meritProgress({ level: "SENIOR", monthsActive: 20, cycleClosurePct: 95 }).next).toBe("LEADER");
    expect(meritProgress({ level: "LEADER", monthsActive: 20, cycleClosurePct: 95 }).next).toBeNull();
  });

  it("cierre de ciclos, permanencia, phantom y meses", () => {
    expect(cycleClosurePct(0, 0)).toBeNull();
    expect(cycleClosurePct(17, 20)).toBe(85);
    const b = retentionBonusProgress({ monthsContinuous: 6, ratingsCount: 20, specialistAvg: 9, profession: "PSYCHOLOGIST" });
    expect(b).toMatchObject({ monthsPct: 50, qualityOk: true, eligible: false, referenceAmountClp: 450_000, poolPctOfEbitda: 6 });
    expect(retentionBonusProgress({ monthsContinuous: 20, ratingsCount: 0, specialistAvg: null, profession: "X" })).toMatchObject({ monthsPct: 100, qualityOk: false, referenceAmountClp: null });
    expect([phantomVestingPct(23), phantomVestingPct(24), phantomVestingPct(36)]).toEqual([0, 50, 100]);
    expect(monthsBetween(new Date(2026, 0, 15), new Date(2026, 3, 14))).toBe(2);
    expect(monthsBetween(new Date(2026, 0, 15), new Date(2026, 3, 15))).toBe(3);
    expect(monthsBetween(new Date(2027, 0, 1), new Date(2026, 0, 1))).toBe(0);
  });
});

describe("bono de permanencia: calidad (regla aprobada)", () => {
  const base = { monthsContinuous: 14, profession: "PSYCHIATRIST" };
  it("exige promedio ≥ 8,5 con al menos 15 encuestas válidas en el año", () => {
    expect(retentionBonusProgress({ ...base, ratingsCount: 15, specialistAvg: 8.5 }).eligible).toBe(true);
    expect(retentionBonusProgress({ ...base, ratingsCount: 14, specialistAvg: 9.8 }).eligible).toBe(false);
    expect(retentionBonusProgress({ ...base, ratingsCount: 40, specialistAvg: 8.49 }).eligible).toBe(false);
    expect(retentionBonusProgress({ ...base, monthsContinuous: 11, ratingsCount: 40, specialistAvg: 9.5 }).eligible).toBe(false);
  });
});

describe("phantom equity (regla aprobada)", () => {
  const annex = new Date(2025, 0, 10);
  it("cliff estricto: 0 % antes del mes 24, 50 % en el 24 y 100 % en el 36", () => {
    expect(phantomVestingPct(0)).toBe(0);
    expect(phantomVestingPct(23)).toBe(0);
    expect(phantomVestingPct(24)).toBe(50);
    expect(phantomVestingPct(35)).toBe(50);
    expect(phantomVestingPct(36)).toBe(100);
    expect(phantomPosition({ annexSignedAt: annex, status: "ACTIVE", statusChangedAt: null, poolSharePct: 1, asOf: new Date(2027, 0, 10) }))
      .toMatchObject({ monthsSinceAnnex: 24, vestedPct: 50, vestedPoolPct: 0.5, nextMilestoneMonths: 36, forfeited: false });
  });

  it("bad leaver pierde lo no devengado; good leaver conserva lo consolidado al egreso", () => {
    expect(phantomPosition({ annexSignedAt: annex, status: "BAD_LEAVER", statusChangedAt: new Date(2028, 5, 1), poolSharePct: 1, asOf: new Date(2028, 6, 1) }))
      .toMatchObject({ vestedPct: 0, forfeited: true, nextMilestoneMonths: null });
    expect(phantomPosition({ annexSignedAt: annex, status: "GOOD_LEAVER", statusChangedAt: new Date(2027, 5, 1), poolSharePct: 1, asOf: new Date(2029, 0, 1) }).vestedPct).toBe(50);
  });

  it("para cobrar la distribución del año hay que estar activo al cierre del ejercicio", () => {
    // Mes 24 se cumple el 10-01-2027: el ejercicio 2026 cierra con 23 meses (0 %).
    expect(phantomDistributionEligible({ annexSignedAt: annex, status: "ACTIVE", statusChangedAt: null, fiscalYear: 2026 })).toBe(false);
    expect(phantomDistributionEligible({ annexSignedAt: annex, status: "ACTIVE", statusChangedAt: null, fiscalYear: 2027 })).toBe(true);
    // Egresó antes del cierre de 2027: no cobra 2027.
    expect(phantomDistributionEligible({ annexSignedAt: annex, status: "GOOD_LEAVER", statusChangedAt: new Date(2027, 10, 30), fiscalYear: 2027 })).toBe(false);
    // Egresó en 2028: estuvo activo al cierre de 2027, ese año sí lo devengó.
    expect(phantomDistributionEligible({ annexSignedAt: annex, status: "BAD_LEAVER", statusChangedAt: new Date(2028, 2, 1), fiscalYear: 2027 })).toBe(true);
  });
});

describe("sala de video: calidad", () => {
  const ok = { cameraOk: true, microphoneOk: true, downKbps: 2000, rttMs: 80, privateEnvironment: true };

  it("prueba pre-sala: video, solo audio o bloqueo", () => {
    expect(preflightVerdict(ok).verdict).toBe("VIDEO");
    expect(preflightVerdict({ ...ok, cameraOk: false }).verdict).toBe("AUDIO_ONLY");
    expect(preflightVerdict({ ...ok, downKbps: 300 }).verdict).toBe("AUDIO_ONLY");
    expect(preflightVerdict({ ...ok, microphoneOk: false }).verdict).toBe("BLOCKED");
    expect(preflightVerdict({ ...ok, privateEnvironment: false }).verdict).toBe("BLOCKED");
    expect(preflightVerdict({ ...ok, downKbps: 30 }).verdict).toBe("BLOCKED");
  });

  it("pasa a solo audio tras 3 muestras malas seguidas y no oscila", () => {
    const bad = { packetLossPct: 20, bitrateKbps: 100, rttMs: 900 };
    const good = { packetLossPct: 0, bitrateKbps: 1500, rttMs: 50 };
    expect(isBadSample(bad)).toBe(true);
    expect(isBadSample({ packetLossPct: null, bitrateKbps: 0, rttMs: null })).toBe(false);
    const m = new AudioFallbackMonitor();
    expect([m.push(bad), m.push(good), m.push(bad), m.push(bad)]).toEqual([false, false, false, false]);
    expect(m.push(bad)).toBe(true);
    expect(m.push(bad)).toBe(false);
    expect(m.audioOnly).toBe(true);
    m.reset();
    expect(m.audioOnly).toBe(false);
  });

  it("la sala abre 10 min antes y cierra 15 min después", () => {
    expect(joinWindow(at(0.2), at(1), now)).toBe("TOO_EARLY");
    expect(joinWindow(at(0.1), at(1), now)).toBe("OPEN");
    expect(joinWindow(at(-2), at(-0.3), now)).toBe("CLOSED");
  });
});
