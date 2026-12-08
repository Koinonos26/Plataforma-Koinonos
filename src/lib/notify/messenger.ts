/**
 * Avisos transaccionales al paciente (o a su representante legal).
 *
 * Plantillas WhatsApp aprobadas (todas categoría UTILITY, textos exactos en
 * docs/plantillas-whatsapp.md): recordatorio_48h, recordatorio_2h,
 * alerta_rom_24h e inactividad_12d. Nunca llevan datos clínicos: nombre de
 * pila, fecha y hora, créditos ya pagados y un enlace al portal.
 *
 * Este módulo solo envía y clasifica la respuesta. La política de reintentos
 * (máximo 2, +5 y +15 min, solo 5xx o timeout sin wamid) y el respaldo por
 * correo viven en modules/retention/domain/outbox.ts.
 */
import { isRealProduction } from "@/lib/env";
import nodemailer from "nodemailer";

export type WhatsAppTemplate = "recordatorio_48h" | "recordatorio_2h" | "alerta_rom_24h" | "inactividad_12d";
export type TriggerType = WhatsAppTemplate | "receta_vence_25d";

/**
 * Resultado de un envío por WhatsApp Cloud API.
 *  - TRANSIENT: 5xx o timeout/red. Solo se reintenta si no hay wamid.
 *  - PERMANENT: 4xx (número sin WhatsApp, bloqueado, plantilla rechazada, límite) o respuesta anómala.
 */
export type WhatsAppResult =
  | { ok: true; wamid: string }
  | { ok: false; kind: "TRANSIENT" | "PERMANENT"; status: number | null; code: number | null; error: string; wamid: string | null };

export interface WhatsAppSender {
  readonly channel: "WHATSAPP" | "CONSOLE";
  send(toE164: string, template: WhatsAppTemplate, params: string[]): Promise<WhatsAppResult>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  readonly channel: "SMTP" | "CONSOLE";
  send(msg: EmailMessage): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* WhatsApp                                                                   */
/* -------------------------------------------------------------------------- */

function wamidOf(body: unknown): string | null {
  const id = (body as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export class WhatsAppCloudSender implements WhatsAppSender {
  readonly channel = "WHATSAPP" as const;
  constructor(
    private readonly cfg: { phoneNumberId: string; accessToken: string; graphVersion: string; language: string; timeoutMs?: number },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(toE164: string, template: WhatsAppTemplate, params: string[]): Promise<WhatsAppResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.cfg.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: toE164.replace(/^\+/, ""),
          type: "template",
          template: {
            name: template,
            language: { code: this.cfg.language },
            components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
          },
        }),
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
      });
    } catch (e) {
      // Timeout o error de red: no sabemos si Meta lo recibió, pero no hay wamid.
      return { ok: false, kind: "TRANSIENT", status: null, code: null, error: e instanceof Error ? e.name : "NETWORK", wamid: null };
    }
    const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
    const wamid = wamidOf(body);
    if (res.ok) {
      return wamid
        ? { ok: true, wamid }
        : { ok: false, kind: "PERMANENT", status: res.status, code: null, error: "Respuesta sin wamid", wamid: null };
    }
    const code = typeof body?.error?.code === "number" ? body.error.code : null;
    const message = typeof body?.error?.message === "string" ? body.error.message.slice(0, 200) : `HTTP ${res.status}`;
    return { ok: false, kind: res.status >= 500 ? "TRANSIENT" : "PERMANENT", status: res.status, code, error: message, wamid };
  }
}

/** Desarrollo y pruebas: guarda los envíos y devuelve un wamid ficticio. Prohibido en producción. */
export class ConsoleWhatsAppSender implements WhatsAppSender {
  readonly channel = "CONSOLE" as const;
  readonly sent: { to: string; template: WhatsAppTemplate; params: string[] }[] = [];
  /** Respuestas programadas para pruebas (se consumen en orden). */
  readonly scripted: WhatsAppResult[] = [];
  async send(to: string, template: WhatsAppTemplate, params: string[]): Promise<WhatsAppResult> {
    if (isRealProduction()) throw new Error("ConsoleWhatsAppSender no se usa en producción");
    this.sent.push({ to, template, params });
    const next = this.scripted.shift();
    if (next) return next;
    console.info(`[wa:dev] ${template} → ${to.slice(0, 4)}•••${to.slice(-3)}: ${params.join(" | ")}`);
    return { ok: true, wamid: `wamid.dev.${this.sent.length}` };
  }
}

/* -------------------------------------------------------------------------- */
/* Correo                                                                     */
/* -------------------------------------------------------------------------- */

export class SmtpEmailSender implements EmailSender {
  readonly channel = "SMTP" as const;
  private readonly transport: ReturnType<typeof nodemailer.createTransport>;
  constructor(smtpUrl: string, private readonly from: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(msg: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, to: msg.to, subject: msg.subject, text: msg.text });
  }
}

export class ConsoleEmailSender implements EmailSender {
  readonly channel = "CONSOLE" as const;
  readonly sent: EmailMessage[] = [];
  failNext = false;
  async send(msg: EmailMessage): Promise<void> {
    if (isRealProduction()) throw new Error("ConsoleEmailSender no se usa en producción");
    if (this.failNext) {
      this.failNext = false;
      throw new Error("SMTP simulado caído");
    }
    this.sent.push(msg);
    console.info(`[email:dev] ${msg.subject} → ${msg.to.replace(/^(.).*@/, "$1•••@")}`);
  }
}

/* -------------------------------------------------------------------------- */
/* Instancias por defecto                                                     */
/* -------------------------------------------------------------------------- */

let wa: WhatsAppSender | undefined;
let email: EmailSender | undefined;

export function defaultWhatsApp(env: NodeJS.ProcessEnv = process.env): WhatsAppSender {
  if (wa) return wa;
  wa =
    env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN
      ? new WhatsAppCloudSender({
          phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
          accessToken: env.WHATSAPP_ACCESS_TOKEN,
          graphVersion: env.WHATSAPP_GRAPH_VERSION ?? "v21.0",
          language: env.WHATSAPP_TEMPLATE_LANGUAGE ?? "es",
        })
      : new ConsoleWhatsAppSender();
  return wa;
}

export function defaultEmail(env: NodeJS.ProcessEnv = process.env): EmailSender {
  if (email) return email;
  email = env.SMTP_URL ? new SmtpEmailSender(env.SMTP_URL, env.EMAIL_FROM ?? "KOINONOS <no-responder@koinonos.cl>") : new ConsoleEmailSender();
  return email;
}

/** Solo pruebas. */
export function setSenders(s: { whatsapp?: WhatsAppSender; email?: EmailSender }): void {
  wa = s.whatsapp;
  email = s.email;
}

/** "lunes 8 de diciembre, 10:30" en hora de Chile. */
export function formatChileDateTime(d: Date): string {
  return new Intl.DateTimeFormat("es-CL", {
    timeZone: "America/Santiago",
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

/** "10:30" en hora de Chile. */
export function formatChileTime(d: Date): string {
  return new Intl.DateTimeFormat("es-CL", { timeZone: "America/Santiago", hour: "2-digit", minute: "2-digit" }).format(d);
}

/** "8 de diciembre de 2026" (fecha civil, sin zona). */
export function formatChileDate(isoDate: string): string {
  return new Intl.DateTimeFormat("es-CL", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${isoDate}T12:00:00Z`));
}
