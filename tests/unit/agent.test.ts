import { describe, expect, it } from "vitest";
import { AgentSnapshot, acceptModelReport, fallbackReport, findings } from "../../src/modules/agent/domain/report";
import { anthropicModel, configuredModel, ModelError, ollamaModel } from "../../src/modules/agent/infrastructure/model";
import { composeReport } from "../../src/modules/agent/application/daily-report";
import { parseReport } from "../../src/modules/agent/ui/report-view";

const base = {
  generated_at: "2026-12-09T11:00:00Z", date_chile: "2026-12-09",
  agenda_next_7d: { SCHEDULED: 4, CONFIRMED: 6 }, unconfirmed_next_48h: 0,
  last_7d: { completed: 10, no_show: 0, cancelled_late: 0 },
  overdue_payments: { count: 0, total_clp: 0, oldest: [] },
  practitioners_next_7d: [], open_incidents: {}, notices_failed_7d: 0,
  safety_open: { count: 0, oldest_h: null }, episodes_without_signed_plan_21d: [], payouts_pending_clp: 0,
};
const snap = (over: Record<string, unknown> = {}) => AgentSnapshot.parse({ ...base, ...over });

describe("agente: hallazgos e informe automático", () => {
  it("sin pendientes lo dice y muestra cifras", () => {
    const md = fallbackReport(snap());
    expect(md).toContain("Sin pendientes administrativos");
    expect(md).toContain("Horas agendadas en los próximos 7 días: 10");
  });

  it("las alertas de seguridad van primero y derivan al equipo clínico", () => {
    const f = findings(snap({
      safety_open: { count: 1, oldest_h: 5 }, unconfirmed_next_48h: 3,
      overdue_payments: { count: 2, total_clp: 80000, oldest: [{ patient: "P-ABC123", amount_clp: 50000, days_overdue: 12, status: "PENDING", gateway: "KHIPU", installment: null }] },
    }));
    expect(f[0]!.text).toMatch(/alerta de seguridad.*equipo clínico/);
    expect(f.map((x) => x.priority)).toEqual([1, 1, 2]);
    expect(f[2]!.text).toContain("P-ABC123");
  });

  it("detecta agenda con espacio y profesionales sin horario", () => {
    const f = findings(snap({ practitioners_next_7d: [
      { code: "PR-AAAAAA", profession: "Psicología", available_h: 20, booked_h: 2, occupancy_pct: 10 },
      { code: "PR-BBBBBB", profession: "Psiquiatría", available_h: 0, booked_h: 0, occupancy_pct: null },
      { code: "PR-CCCCCC", profession: "Psicología", available_h: 20, booked_h: 15, occupancy_pct: 75 },
    ] }));
    expect(f.some((x) => x.text.includes("PR-AAAAAA") && x.text.includes("Agenda con espacio"))).toBe(true);
    expect(f.some((x) => x.text.includes("Sin horario publicado") && x.text.includes("PR-BBBBBB"))).toBe(true);
    expect(f.some((x) => x.text.includes("PR-CCCCCC"))).toBe(false);
  });
});

describe("agente: filtro de salida del modelo", () => {
  it.each([
    ["## Informe\n\n- Llamar al 11.111.111-1", "PII_PATTERN"],
    ["## Informe\n\n- Escribir a ana@correo.cl", "PII_PATTERN"],
    ["## Informe\n\n- Llamar al +56 9 1234 5678", "PII_PATTERN"],
    ["Hola, aquí está tu informe de hoy con todo", "FORMAT"],
    ["", "EMPTY"],
  ])("descarta %j", (text, reason) => {
    expect(acceptModelReport(text)).toEqual({ ok: false, reason });
  });
  it("acepta un informe con códigos seudónimos", () => {
    expect(acceptModelReport("## Informe del 2026-12-09\n\n- P-ABC123 tiene un cobro vencido.").ok).toBe(true);
  });
});

describe("agente: conector de modelo", () => {
  const fakeFetch = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("elige proveedor por variables de entorno", () => {
    expect(configuredModel({})).toBeNull();
    expect(configuredModel({ ANTHROPIC_API_KEY: "x" })?.name).toBe("claude-haiku-5-5");
    expect(configuredModel({ ANTHROPIC_API_KEY: "x", AGENT_MODEL: "claude-opus-5-5" })?.name).toBe("claude-opus-5-5");
    expect(configuredModel({ ANTHROPIC_API_KEY: "x", AGENT_MODEL_PROVIDER: "none" })).toBeNull();
    expect(configuredModel({ AGENT_MODEL_PROVIDER: "ollama", OLLAMA_URL: "http://x", AGENT_MODEL: "qwen3:8b" })?.name).toBe("ollama:qwen3:8b");
    expect(configuredModel({ AGENT_MODEL_PROVIDER: "ollama", OLLAMA_URL: "http://x" })).toBeNull();
  });

  it("Anthropic: une los bloques de texto y lee el uso", async () => {
    const m = anthropicModel("k", "claude-haiku-5-5", fakeFetch(200, {
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "## Informe" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 3 },
    }));
    expect(await m.generate("s", "u")).toEqual({ text: "## Informe", inputTokens: 10, outputTokens: 3 });
  });

  it("Anthropic: negativa, corte y error HTTP lanzan ModelError", async () => {
    await expect(anthropicModel("k", undefined, fakeFetch(200, { content: [], stop_reason: "refusal" })).generate("s", "u")).rejects.toMatchObject({ code: "REFUSAL" });
    await expect(anthropicModel("k", undefined, fakeFetch(200, { content: [], stop_reason: "max_tokens" })).generate("s", "u")).rejects.toMatchObject({ code: "TRUNCATED" });
    await expect(anthropicModel("k", undefined, fakeFetch(529, {})).generate("s", "u")).rejects.toBeInstanceOf(ModelError);
  });

  it("Ollama: lee message.content", async () => {
    const m = ollamaModel("http://localhost:11434/", "qwen3:8b", fakeFetch(200, { message: { content: "## Hola" }, prompt_eval_count: 5, eval_count: 2 }));
    expect(await m.generate("s", "u")).toEqual({ text: "## Hola", inputTokens: 5, outputTokens: 2 });
  });

  it("si el modelo falla, el informe sale igual (automático)", async () => {
    const broken = { name: "roto", generate: async () => { throw new ModelError("HTTP", "500"); } };
    const r = await composeReport(snap({ unconfirmed_next_48h: 2 }), broken);
    expect(r).toMatchObject({ status: "FALLBACK", note: "MODELO_HTTP" });
    expect(r.reportMd).toContain("2 horas de las próximas 48 h sin confirmar");
  });
});

describe("agente: vista del informe", () => {
  it("interpreta títulos, viñetas y párrafos sin HTML", () => {
    expect(parseReport("## A\n\n### B\n- uno\n- dos\ntexto <b>x</b>")).toEqual([
      { kind: "h2", text: "A" }, { kind: "h3", text: "B" }, { kind: "ul", items: ["uno", "dos"] }, { kind: "p", text: "texto <b>x</b>" },
    ]);
  });
});
