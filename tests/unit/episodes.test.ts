import { describe, expect, it } from "vitest";
import {
  DocSaveInput, FormulationContent, GoalInput, isFormulationSignable, isPlanSignable, PlanContent, processSteps, type ProcessState,
} from "@/modules/clinical/domain/episodes";

const base: ProcessState = {
  consentComplete: true, hasOpenEpisode: true, sessionsDone: 0, formulationSigned: false, formulationDraft: false,
  activeGoals: 0, planSigned: false, planDraft: false, sessionsSincePlan: 0,
};
const tones = (s: Partial<ProcessState>) => Object.fromEntries(processSteps({ ...base, ...s }).map((x) => [x.key, x.tone]));

describe("ficha unificada: formulación y plan", () => {
  const f = FormulationContent.parse({
    presenting: "Ánimo bajo hace 3 meses", predisposing: "", precipitating: "", perpetuating: "Aislamiento y rumiación", protective: "", hypothesis: "La pérdida laboral activó un esquema de fracaso",
  });

  it("la formulación se firma solo con problema, mantenedores e hipótesis", () => {
    expect(isFormulationSignable(f)).toBe(true);
    expect(isFormulationSignable({ ...f, hypothesis: "corta" })).toBe(false);
    expect(isFormulationSignable({ ...f, perpetuating: "" })).toBe(false);
  });

  it("el plan exige intervenciones, acuerdo con el paciente y al menos un objetivo", () => {
    const p = PlanContent.parse({ interventions: "Activación conductual y reestructuración", frequency: "WEEKLY", estimatedSessions: "12", agreedWithPatient: true });
    expect(p.estimatedSessions).toBe(12);
    expect(p.measures).toEqual([]);
    expect(isPlanSignable(p, 1)).toEqual({ ok: true });
    expect(isPlanSignable(p, 0)).toEqual({ ok: false, reason: "GOALS" });
    expect(isPlanSignable({ ...p, agreedWithPatient: false }, 2)).toEqual({ ok: false, reason: "AGREEMENT" });
    expect(isPlanSignable({ ...p, interventions: "TCC" }, 2)).toEqual({ ok: false, reason: "INTERVENTIONS" });
    expect(() => PlanContent.parse({ ...p, frequency: "DIARIA" })).toThrow();
    expect(() => PlanContent.parse({ ...p, estimatedSessions: 0 })).toThrow();
  });

  it("guardar sin firmar es el valor por defecto", () => {
    expect(DocSaveInput(FormulationContent).parse({ content: f }).sign).toBe(false);
  });

  it("un objetivo necesita texto y criterio", () => {
    expect(() => GoalInput.parse({ title: "Dormir", criterion: "" })).toThrow();
    expect(GoalInput.parse({ title: " Volver a dormir ", criterion: "6 horas, 5 noches" }).title).toBe("Volver a dormir");
  });
});

describe("ficha unificada: próximos pasos de la portada", () => {
  it("sin episodio pide abrirlo y no muestra el resto", () => {
    const s = processSteps({ ...base, hasOpenEpisode: false });
    expect(s.map((x) => x.key)).toEqual(["episode", "consent"]);
  });

  it("sin consentimiento queda atrasado y primero", () => {
    expect(processSteps({ ...base, consentComplete: false })[0]).toMatchObject({ key: "consent", tone: "late" });
  });

  it("la formulación se atrasa al completar la sesión 3", () => {
    expect(tones({ sessionsDone: 2 }).formulation).toBe("pending");
    expect(tones({ sessionsDone: 3 }).formulation).toBe("late");
    expect(tones({ sessionsDone: 3, formulationSigned: true }).formulation).toBe("done");
  });

  it("objetivos y plan se atrasan después de la sesión 3", () => {
    expect(tones({ sessionsDone: 3 })).toMatchObject({ goals: "pending", plan: "pending" });
    expect(tones({ sessionsDone: 4 })).toMatchObject({ goals: "late", plan: "late" });
  });

  it("pide revisar el plan cada 5 sesiones", () => {
    expect(tones({ planSigned: true, sessionsSincePlan: 4 }).plan).toBe("done");
    const s = processSteps({ ...base, planSigned: true, sessionsSincePlan: 5 });
    expect(s.find((x) => x.key === "review")).toMatchObject({ tone: "late" });
    expect(s[0]!.key).toBe("review");
  });

  it("cuenta sesiones en singular y plural", () => {
    expect(processSteps({ ...base, sessionsDone: 1 }).find((x) => x.key === "episode")!.text).toContain("1 sesión realizada");
    expect(processSteps({ ...base, sessionsDone: 2 }).find((x) => x.key === "episode")!.text).toContain("2 sesiones realizadas");
  });
});
