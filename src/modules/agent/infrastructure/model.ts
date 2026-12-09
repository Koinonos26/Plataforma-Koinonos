/**
 * Conector de modelo intercambiable para el agente de gestión.
 *
 * AGENT_MODEL_PROVIDER elige el proveedor:
 *   - "anthropic" (por defecto si existe ANTHROPIC_API_KEY): API de mensajes
 *     de Anthropic. Modelo en AGENT_MODEL (por defecto claude-haiku-5-5).
 *   - "ollama": modelo abierto propio (Qwen, Mistral, Gemma…) servido por
 *     Ollama en OLLAMA_URL. Modelo en AGENT_MODEL (por ejemplo qwen3:8b).
 *   - "none": sin IA; solo el informe automático.
 *
 * Se usa HTTP directo (fetch) porque el proyecto aún no incorpora la
 * biblioteca oficial de Anthropic; el contrato de este archivo no cambia si
 * se agrega después.
 */
export interface ModelResult {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface AgentModel {
  readonly name: string;
  generate(system: string, user: string): Promise<ModelResult>;
}

export class ModelError extends Error {
  constructor(public readonly code: "HTTP" | "REFUSAL" | "TRUNCATED" | "TIMEOUT" | "SHAPE", detail: string) {
    super(`${code}: ${detail}`);
  }
}

type FetchFn = typeof fetch;
const TIMEOUT_MS = 60_000;

async function postJson(fetchFn: FetchFn, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new ModelError("HTTP", `${res.status}`);
    return await res.json();
  } catch (e) {
    if (e instanceof ModelError) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new ModelError("TIMEOUT", `${TIMEOUT_MS} ms`);
    throw new ModelError("HTTP", e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

interface AnthropicResponse {
  content?: { type: string; text?: string }[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export function anthropicModel(apiKey: string, model = "claude-haiku-5-5", fetchFn: FetchFn = fetch): AgentModel {
  return {
    name: model,
    async generate(system, user) {
      const r = (await postJson(fetchFn, "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2026-10-21" },
        { model, max_tokens: 4000, system, messages: [{ role: "user", content: user }] })) as AnthropicResponse;
      if (r.stop_reason === "refusal") throw new ModelError("REFUSAL", "stop_reason=refusal");
      if (r.stop_reason === "max_tokens") throw new ModelError("TRUNCATED", "stop_reason=max_tokens");
      if (!Array.isArray(r.content)) throw new ModelError("SHAPE", "sin content");
      const text = r.content.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      return { text, inputTokens: r.usage?.input_tokens ?? null, outputTokens: r.usage?.output_tokens ?? null };
    },
  };
}

interface OllamaResponse {
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
}

export function ollamaModel(baseUrl: string, model: string, fetchFn: FetchFn = fetch): AgentModel {
  return {
    name: `ollama:${model}`,
    async generate(system, user) {
      const r = (await postJson(fetchFn, `${baseUrl.replace(/\/$/, "")}/api/chat`, {},
        { model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: user }] })) as OllamaResponse;
      if (typeof r.message?.content !== "string") throw new ModelError("SHAPE", "sin message.content");
      return { text: r.message.content, inputTokens: r.prompt_eval_count ?? null, outputTokens: r.eval_count ?? null };
    },
  };
}

/** Modelo configurado por variables de entorno, o null si el agente debe trabajar sin IA. */
export function configuredModel(env: Record<string, string | undefined> = process.env, fetchFn: FetchFn = fetch): AgentModel | null {
  const provider = (env.AGENT_MODEL_PROVIDER ?? (env.ANTHROPIC_API_KEY ? "anthropic" : "none")).trim().toLowerCase();
  const model = env.AGENT_MODEL?.trim() || undefined;
  if (provider === "anthropic" && env.ANTHROPIC_API_KEY) return anthropicModel(env.ANTHROPIC_API_KEY, model, fetchFn);
  if (provider === "ollama" && env.OLLAMA_URL && model) return ollamaModel(env.OLLAMA_URL, model, fetchFn);
  return null;
}
