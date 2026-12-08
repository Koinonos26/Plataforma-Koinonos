/**
 * Reglas de la bandeja de avisos (reglas 5 y 6 aprobadas, 07-12-2026).
 *
 *  - Idempotencia: idempotency_key = sha256(ref_id + ":" + trigger_type), donde
 *    ref_id es la cita (recordatorios y ROM), el plan (inactividad) o la receta.
 *    La base impide repetir la misma clave para el mismo destinatario.
 *  - Canal: plantillas UTILITY → WhatsApp. Si Meta reclasifica una a MARKETING,
 *    el canal principal pasa a correo + aviso in-app y WhatsApp queda solo para
 *    cuentas de alto riesgo. El aviso de receta (día 25) va por correo + in-app.
 *  - Reintentos de WhatsApp: máximo 2 (+5 y +15 min), solo ante 5xx o timeout
 *    sin wamid. Con wamid o error permanente no se reintenta: respaldo
 *    automático por correo e incidencia en el panel de operaciones.
 *
 * Los textos son estrictamente transaccionales (sin datos clínicos) y
 * coinciden con docs/plantillas-whatsapp.md.
 */
import { createHash } from "node:crypto";
import { patientRetention } from "@/config/koinonos.config";
import type { TriggerType, WhatsAppResult, WhatsAppTemplate } from "@/lib/notify/messenger";

export const idempotencyKey = (refId: string, trigger: TriggerType): string =>
  createHash("sha256").update(`${refId}:${trigger}`).digest("hex");

export type Channel = "WHATSAPP" | "EMAIL";

const isWhatsAppTemplate = (t: TriggerType): t is WhatsAppTemplate => t in patientRetention.whatsappTemplates;

/** Canal principal del aviso según la categoría vigente de la plantilla y el riesgo de la cuenta. */
export function primaryChannel(trigger: TriggerType, opts: { highRisk?: boolean } = {}): Channel {
  if (!isWhatsAppTemplate(trigger)) return "EMAIL";
  const category = patientRetention.whatsappTemplates[trigger].category;
  if (category === "UTILITY") return "WHATSAPP";
  return opts.highRisk ? "WHATSAPP" : "EMAIL";
}

/** Cuenta de alto riesgo: créditos pagados por vencer pronto o inactividad prolongada. */
export function isHighRisk(s: { creditsLeft: number; endsAt: Date | null; daysInactive: number }, now = new Date()): boolean {
  const r = patientRetention.highRiskAccount;
  if (s.creditsLeft <= 0) return false;
  const expiresSoon = s.endsAt !== null && s.endsAt.getTime() - now.getTime() <= r.creditsExpiringWithinDays * 86_400_000;
  return expiresSoon || s.daysInactive >= r.inactiveDaysAtLeast;
}

/* -------------------------------------------------------------------------- */
/* Contenido                                                                  */
/* -------------------------------------------------------------------------- */

export interface NoticeContent {
  /** Parámetros {{1}}, {{2}}… de la plantilla WhatsApp (vacío si no aplica). */
  whatsapp: string[];
  email: { subject: string; text: string };
  inApp: { title: string; body: string; link: string };
}

const signature = "\n\nEquipo Koinonos\nEste es un mensaje automático; no respondas a este correo.";

export type NoticeData =
  | { trigger: "recordatorio_48h"; firstName: string; when: string; link: string }
  | { trigger: "recordatorio_2h"; firstName: string; time: string; link: string }
  | { trigger: "alerta_rom_24h"; firstName: string; link: string }
  | { trigger: "inactividad_12d"; firstName: string; creditsLeft: number; expiresOn: string; link: string }
  | { trigger: "receta_vence_25d"; firstName: string; expiresOn: string; link: string };

/** Textos por aviso. `link` es absoluto para WhatsApp y correo; in-app usa la ruta relativa. */
export function noticeContent(d: NoticeData, appUrl: string): NoticeContent {
  const abs = `${appUrl}${d.link}`;
  switch (d.trigger) {
    case "recordatorio_48h":
      return {
        whatsapp: [d.firstName, d.when, abs],
        email: {
          subject: "Recordatorio de tu atención en Koinonos",
          text: `Hola ${d.firstName}:\n\nTe recordamos tu atención en Koinonos el ${d.when} (hora de Chile).\nPuedes confirmar, reprogramar o cancelar sin cargo hasta 24 horas antes en ${abs}.${signature}`,
        },
        inApp: { title: "Tu atención es en 2 días", body: `${d.when} (hora de Chile). Puedes reprogramar sin cargo hasta 24 horas antes.`, link: d.link },
      };
    case "recordatorio_2h":
      return {
        whatsapp: [d.firstName, d.time, abs],
        email: {
          subject: "Tu atención en Koinonos es hoy",
          text: `Hola ${d.firstName}:\n\nTu atención en Koinonos es hoy a las ${d.time} (hora de Chile).\nSi es en línea, ingresa a la sala desde ${abs} unos minutos antes.${signature}`,
        },
        inApp: { title: "Tu atención es hoy", body: `A las ${d.time} (hora de Chile). Si es en línea, entra a la sala unos minutos antes.`, link: d.link },
      };
    case "alerta_rom_24h":
      return {
        whatsapp: [d.firstName, abs],
        email: {
          subject: "Cuestionario breve antes de tu sesión",
          text: `Hola ${d.firstName}:\n\nAntes de tu sesión de mañana tienes un cuestionario breve de seguimiento.\nRespóndelo en ${abs}; toma menos de 5 minutos.${signature}`,
        },
        inApp: { title: "Cuestionario antes de tu sesión", body: "Responde el cuestionario breve de seguimiento antes de tu sesión de mañana. Toma menos de 5 minutos.", link: d.link },
      };
    case "inactividad_12d":
      return {
        whatsapp: [d.firstName, String(d.creditsLeft), d.expiresOn, abs],
        email: {
          subject: "Tienes sesiones pagadas disponibles",
          text: `Hola ${d.firstName}:\n\nTienes ${d.creditsLeft} ${d.creditsLeft === 1 ? "sesión pagada disponible" : "sesiones pagadas disponibles"} en tu plan, vigentes hasta el ${d.expiresOn}.\nPuedes agendarlas en ${abs}.${signature}`,
        },
        inApp: {
          title: "Sesiones pagadas disponibles",
          body: `Tienes ${d.creditsLeft} ${d.creditsLeft === 1 ? "sesión pagada" : "sesiones pagadas"} vigentes hasta el ${d.expiresOn}.`,
          link: d.link,
        },
      };
    case "receta_vence_25d":
      return {
        whatsapp: [],
        email: {
          subject: "Tu receta vence pronto",
          text: `Hola ${d.firstName}:\n\nTu receta emitida en Koinonos vence el ${d.expiresOn}.\nSi necesitas continuar el tratamiento, agenda un control con tu médico en ${abs}.${signature}`,
        },
        inApp: { title: "Tu receta vence pronto", body: `Vence el ${d.expiresOn}. Si necesitas continuar el tratamiento, agenda un control con tu médico.`, link: d.link },
      };
  }
}

/* -------------------------------------------------------------------------- */
/* Decisión tras un intento por WhatsApp                                      */
/* -------------------------------------------------------------------------- */

export type IncidentKind = "WHATSAPP_PERMANENT_ERROR" | "WHATSAPP_RETRIES_EXHAUSTED" | "EMAIL_FAILED" | "NO_CONTACT";

export type WhatsAppDecision =
  | { action: "SENT"; wamid: string }
  | { action: "RETRY"; attempts: number; nextAttemptAt: Date; error: string }
  | { action: "FALLBACK_EMAIL"; attempts: number; wamid: string | null; error: string; incident: IncidentKind };

/**
 * `attemptsBefore` = intentos de WhatsApp ya hechos antes de este. Con la
 * configuración aprobada ([5, 15]) hay como máximo 3 intentos: el original y 2 reintentos.
 */
export function decideAfterWhatsApp(attemptsBefore: number, r: WhatsAppResult, now = new Date()): WhatsAppDecision {
  const attempts = attemptsBefore + 1;
  if (r.ok) return { action: "SENT", wamid: r.wamid };
  const error = `${r.kind}${r.status ? ` ${r.status}` : ""}${r.code ? ` (${r.code})` : ""}: ${r.error}`.slice(0, 300);
  if (r.wamid) return { action: "FALLBACK_EMAIL", attempts, wamid: r.wamid, error, incident: "WHATSAPP_PERMANENT_ERROR" };
  if (r.kind === "PERMANENT") return { action: "FALLBACK_EMAIL", attempts, wamid: null, error, incident: "WHATSAPP_PERMANENT_ERROR" };
  const delays = patientRetention.whatsappRetryDelaysMinutes;
  if (attempts <= delays.length) {
    return { action: "RETRY", attempts, nextAttemptAt: new Date(now.getTime() + delays[attempts - 1]! * 60_000), error };
  }
  return { action: "FALLBACK_EMAIL", attempts, wamid: null, error, incident: "WHATSAPP_RETRIES_EXHAUSTED" };
}
