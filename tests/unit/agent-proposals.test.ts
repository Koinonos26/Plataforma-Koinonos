import { describe, expect, it } from "vitest";
import { Candidates, buildProposal, planProposals, proposalIsClean, type Candidate } from "../../src/modules/agent/domain/proposals";

const now = new Date("2026-12-10T11:00:00Z");
const call: Candidate = {
  kind: "CALL_TO_CONFIRM", entity_type: "appointment", entity_id: "11111111-1111-1111-1111-111111111111", target_code: "P-ABC123",
  facts: { starts_at: "2026-12-11T13:00:00Z", starts_local: "11-12-2026 10:00", practitioner: "PR-AAAAAA", modality: "ONLINE" },
};
const pay: Candidate = {
  kind: "PAYMENT_REMINDER", entity_type: "payment", entity_id: "22222222-2222-2222-2222-222222222222", target_code: "P-ABC123",
  facts: { amount_clp: 50000, days_overdue: 12, due_local: "28-11-2026", installment: 2, patient_overdue_count: 2, patient_overdue_clp: 80000 },
};
const safety: Candidate = { kind: "SAFETY_ASSIGNMENT_CHECK", entity_type: null, entity_id: null, target_code: null, facts: { count: 1, oldest_h: 5 } };

describe("agente, etapa 2: propuestas con texto fijo", () => {
  it("llamar para confirmar: tarea del equipo, vence a la hora de la cita", () => {
    const p = buildProposal(call, now);
    expect(p.audience).toBe("STAFF");
    expect(p.title).toBe("Llamar a P-ABC123 para confirmar su hora del 11-12-2026 a las 10:00");
    expect(p.draftMd).toContain("{nombre}");
    expect(p.draftMd).toContain("(en línea)");
    expect(p.expiresAt.toISOString()).toBe("2026-12-11T13:00:00.000Z");
  });

  it("recordatorio de pago: dirigido al paciente, con monto y cuota, sin tocar el cobro", () => {
    const p = buildProposal(pay, now);
    expect(p.audience).toBe("PATIENT");
    expect(p.draftMd).toContain("$50.000 (cuota 2) con vencimiento el 28-11-2026");
    expect(p.rationale).toContain("2 cobros vencidos por $80.000");
    expect(p.rationale).toContain("no modifica el cobro");
  });

  it("alertas de seguridad: solo nota a la dirección clínica, sin código de paciente", () => {
    const p = buildProposal(safety, now);
    expect(p.audience).toBe("CLINICAL_LEAD");
    expect(p.targetCode).toBeNull();
    expect(p.rationale).toMatch(/nunca propone contactar al paciente/);
  });

  it("quita repetidas, vencidas y las que traen datos personales", () => {
    const past = { ...call, entity_id: "33333333-3333-3333-3333-333333333333", facts: { ...call.facts, starts_at: "2026-12-10T10:00:00Z" } };
    const plan = planProposals([call, call, pay, past], new Set([`PAYMENT_REMINDER:${pay.entity_id}`]), now);
    expect(plan.map((p) => p.kind)).toEqual(["CALL_TO_CONFIRM"]);
    const leaky = { ...buildProposal(call, now), draftMd: "Llamar al +56 9 1234 5678" };
    expect(proposalIsClean(leaky)).toBe(false);
  });

  it("valida la forma de los candidatos que entrega la base", () => {
    expect(Candidates.parse([call, pay, safety])).toHaveLength(3);
    expect(() => Candidates.parse([{ ...safety, kind: "SEND_MONEY" }])).toThrow();
  });
});
