/**
 * Proveedor DTE autorizado (LibreDTE, Haulmer/OpenFactura, Facto u otro).
 *
 * La plataforma arma y timbra el XML (folio CAF + TED). El proveedor lo firma
 * con el certificado digital del emisor, lo envía al SII en el sobre que
 * corresponde (EnvioDTE o EnvioBOLETA) y devuelve el track id y el estado.
 *
 * Contrato HTTP neutro (DTE_API_URL, DTE_API_KEY):
 *   POST {url}/documents  { issuerRut, dteType, folio, xmlBase64 (ISO-8859-1) }
 *     → 200 { trackId, status: "SENT"|"ACCEPTED"|"ACCEPTED_WITH_REPAIRS"|"REJECTED", detail? }
 *     → 5xx / timeout: el despacho deja el DTE en contingencia y reintenta.
 *   GET {url}/documents/{issuerRut}/{dteType}/{folio}  → mismo cuerpo (estado SII).
 * Para un proveedor con otra API se escribe otra clase de esta interfaz.
 */
import { isRealProduction } from "@/lib/env";
export type ProviderStatus = "SENT" | "ACCEPTED" | "ACCEPTED_WITH_REPAIRS" | "REJECTED";
export interface ProviderResult { trackId: string | null; status: ProviderStatus; detail?: string }

export interface DteProvider {
  readonly name: string;
  send(i: { issuerRut: string; dteType: number; folio: number; xml: string }): Promise<ProviderResult>;
  status(i: { issuerRut: string; dteType: number; folio: number }): Promise<ProviderResult>;
}

/** Error transitorio (red, 5xx): el documento pasa a contingencia. */
export class DteProviderUnavailable extends Error {}

const STATUSES = new Set<ProviderStatus>(["SENT", "ACCEPTED", "ACCEPTED_WITH_REPAIRS", "REJECTED"]);

export class HttpDteProvider implements DteProvider {
  constructor(readonly name: string, private readonly cfg: { baseUrl: string; apiKey: string }, private readonly fetchImpl: typeof fetch = fetch) {}

  private async req(path: string, init: RequestInit): Promise<ProviderResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new DteProviderUnavailable(e instanceof Error ? e.message : "sin respuesta");
    }
    const text = await res.text();
    if (res.status >= 500 || res.status === 429) throw new DteProviderUnavailable(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    if (!res.ok) return { trackId: null, status: "REJECTED", detail: `HTTP ${res.status}: ${text.slice(0, 300)}` };
    const body = JSON.parse(text) as { trackId?: unknown; status?: unknown; detail?: unknown };
    if (!STATUSES.has(body.status as ProviderStatus)) throw new DteProviderUnavailable(`Estado desconocido: ${String(body.status)}`);
    return { trackId: typeof body.trackId === "string" ? body.trackId : null, status: body.status as ProviderStatus, detail: typeof body.detail === "string" ? body.detail : undefined };
  }

  send(i: { issuerRut: string; dteType: number; folio: number; xml: string }) {
    return this.req("/documents", {
      method: "POST",
      body: JSON.stringify({ issuerRut: i.issuerRut, dteType: i.dteType, folio: i.folio, xmlBase64: Buffer.from(i.xml, "latin1").toString("base64") }),
    });
  }
  status(i: { issuerRut: string; dteType: number; folio: number }) {
    return this.req(`/documents/${encodeURIComponent(i.issuerRut)}/${i.dteType}/${i.folio}`, { method: "GET" });
  }
}

/** Desarrollo y pruebas: acepta todo (o falla a pedido). Prohibido en producción. */
export class FakeDteProvider implements DteProvider {
  readonly name = "fake";
  readonly sent: { issuerRut: string; dteType: number; folio: number; xml: string }[] = [];
  /** Próximos envíos que fallan como caída del SII. */
  failNext = 0;
  rejectNext = 0;
  constructor() {
    if (isRealProduction()) throw new Error("El proveedor DTE simulado está prohibido en producción");
  }
  async send(i: { issuerRut: string; dteType: number; folio: number; xml: string }): Promise<ProviderResult> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new DteProviderUnavailable("SII no disponible (simulado)");
    }
    this.sent.push(i);
    if (this.rejectNext > 0) {
      this.rejectNext--;
      return { trackId: null, status: "REJECTED", detail: "Rechazo simulado" };
    }
    return { trackId: `T${Date.now()}${this.sent.length}`, status: "ACCEPTED" };
  }
  async status(): Promise<ProviderResult> {
    return { trackId: null, status: "ACCEPTED" };
  }
}

let current: DteProvider | undefined;
export function dteProvider(env: NodeJS.ProcessEnv = process.env): DteProvider {
  current ??= env.DTE_API_URL && env.DTE_API_KEY ? new HttpDteProvider(env.DTE_PROVIDER ?? "dte", { baseUrl: env.DTE_API_URL, apiKey: env.DTE_API_KEY }) : new FakeDteProvider();
  return current;
}
/** Solo pruebas. */
export function setDteProvider(p: DteProvider | undefined): void {
  current = p;
}
