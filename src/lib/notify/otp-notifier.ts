/**
 * Envío de códigos OTP (consentimiento informado, verificación de teléfono).
 *
 * - WhatsAppCloudNotifier: API de WhatsApp Cloud (Meta) con una plantilla de
 *   autenticación aprobada (WHATSAPP_OTP_TEMPLATE). Las plantillas de
 *   autenticación requieren el código como parámetro del cuerpo y del botón.
 *   [VERIFICAR versión de la Graph API y formato de la plantilla al activar la cuenta.]
 * - ConsoleNotifier: solo desarrollo. En producción se niega a funcionar.
 */
import { isRealProduction } from "@/lib/env";
export interface OtpNotifier {
  readonly channel: "WHATSAPP" | "SMS" | "EMAIL" | "CONSOLE";
  send(toE164: string, code: string, purpose: string): Promise<void>;
}

export class ConsoleNotifier implements OtpNotifier {
  readonly channel = "CONSOLE" as const;
  async send(toE164: string, code: string, purpose: string) {
    if (isRealProduction()) throw new Error("ConsoleNotifier no se usa en producción");
    console.info(`[otp:dev] ${purpose} → ${maskPhone(toE164)}: ${code}`);
  }
}

export class WhatsAppCloudNotifier implements OtpNotifier {
  readonly channel = "WHATSAPP" as const;
  constructor(
    private readonly cfg: { phoneNumberId: string; accessToken: string; template: string; graphVersion: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(toE164: string, code: string) {
    const res = await this.fetchImpl(
      `https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${this.cfg.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: toE164.replace(/^\+/, ""),
          type: "template",
          template: {
            name: this.cfg.template,
            language: { code: "es" },
            components: [
              { type: "body", parameters: [{ type: "text", text: code }] },
              { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
            ],
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) throw new Error(`WhatsApp respondió ${res.status}`);
  }
}

export function maskPhone(e164: string): string {
  return e164.length > 6 ? `${e164.slice(0, 4)} ••• ${e164.slice(-3)}` : "•••";
}

let notifier: OtpNotifier | undefined;
export function otpNotifier(env: NodeJS.ProcessEnv = process.env): OtpNotifier {
  if (notifier) return notifier;
  if (env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN) {
    notifier = new WhatsAppCloudNotifier({
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      template: env.WHATSAPP_OTP_TEMPLATE ?? "koinonos_otp",
      graphVersion: env.WHATSAPP_GRAPH_VERSION ?? "v21.0",
    });
  } else {
    notifier = new ConsoleNotifier();
  }
  return notifier;
}

/** Solo pruebas. */
export function setOtpNotifier(n: OtpNotifier | undefined): void {
  notifier = n;
}
