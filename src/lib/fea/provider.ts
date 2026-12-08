/**
 * Firma electrónica avanzada (FEA, Ley 19.799) de recetas retenidas y cheque.
 *
 * Flujo: al emitir la receta, la plataforma envía el documento canónico (JSON
 * con su SHA-256) al proveedor de firma acreditado; el médico firma en el
 * flujo del proveedor (segundo factor, certificado en dispositivo seguro) y el
 * proveedor confirma por webhook (/api/webhooks/fea, HMAC con
 * FEA_WEBHOOK_SECRET). Solo entonces la receta deja de estar PENDIENTE_FEA.
 *
 * El adaptador HTTP habla un contrato neutro (POST {FEA_PROVIDER_URL}/signing-requests).
 * Para un proveedor con API distinta se implementa otra clase de esta interfaz;
 * el resto de la plataforma no cambia.
 */
import { isRealProduction } from "@/lib/env";
export interface SigningRequest {
  prescriptionId: string;
  documentJson: string;
  documentSha256: string;
  signerUserId: string;
}

export interface SigningStart {
  requestId: string;
  /** URL donde el médico completa la firma; null si el proveedor notifica por otro medio (app móvil). */
  redirectUrl: string | null;
}

export interface FeaProvider {
  readonly name: string;
  startSigning(req: SigningRequest): Promise<SigningStart>;
}

export class FeaNotConfiguredError extends Error {
  constructor() {
    super("FEA_NOT_CONFIGURED");
  }
}

export class HttpFeaProvider implements FeaProvider {
  constructor(
    readonly name: string,
    private readonly cfg: { baseUrl: string; apiKey: string; callbackUrl: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async startSigning(req: SigningRequest): Promise<SigningStart> {
    const res = await this.fetchImpl(`${this.cfg.baseUrl.replace(/\/$/, "")}/signing-requests`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        externalId: req.prescriptionId,
        documentBase64: Buffer.from(req.documentJson, "utf8").toString("base64"),
        documentSha256: req.documentSha256,
        signerRef: req.signerUserId,
        signatureLevel: "ADVANCED",
        callbackUrl: this.cfg.callbackUrl,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Proveedor FEA respondió ${res.status}`);
    const body = (await res.json()) as { id?: unknown; signUrl?: unknown };
    if (typeof body.id !== "string") throw new Error("Proveedor FEA sin identificador de solicitud");
    return { requestId: body.id, redirectUrl: typeof body.signUrl === "string" && body.signUrl.startsWith("https://") ? body.signUrl : null };
  }
}

/**
 * Desarrollo y pruebas: registra la solicitud y no firma nada. La receta queda
 * PENDIENTE_FEA hasta que se simule el webhook. Prohibido en producción.
 */
export class DevFeaProvider implements FeaProvider {
  readonly name = "dev";
  readonly requests: SigningRequest[] = [];
  async startSigning(req: SigningRequest): Promise<SigningStart> {
    if (isRealProduction()) throw new FeaNotConfiguredError();
    this.requests.push(req);
    console.info(`[fea:dev] solicitud de firma para receta ${req.prescriptionId} (sha256 ${req.documentSha256.slice(0, 12)}…)`);
    return { requestId: `dev-${req.prescriptionId}`, redirectUrl: null };
  }
}

let provider: FeaProvider | undefined;
export function feaProvider(env: NodeJS.ProcessEnv = process.env): FeaProvider {
  if (provider) return provider;
  const appUrl = (env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  provider =
    env.FEA_PROVIDER_URL && env.FEA_API_KEY
      ? new HttpFeaProvider(env.FEA_PROVIDER_NAME ?? "fea", { baseUrl: env.FEA_PROVIDER_URL, apiKey: env.FEA_API_KEY, callbackUrl: `${appUrl}/api/webhooks/fea` })
      : new DevFeaProvider();
  return provider;
}

/** Solo pruebas. */
export function setFeaProvider(p: FeaProvider | undefined): void {
  provider = p;
}

/** Cuerpo del webhook de confirmación de firma. */
export interface FeaWebhookBody {
  prescriptionId: string;
  provider: string;
  signatureRef: string;
  signedDocumentSha256: string;
  status: "SIGNED" | "REJECTED";
}

/** Ventana de tolerancia del timestamp del webhook (anti-replay). */
export const FEA_WEBHOOK_TOLERANCE_SECONDS = 300;
