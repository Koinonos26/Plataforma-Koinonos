/**
 * Agente de gestión, etapa 1: informe diario de solo lectura.
 *
 * El modelo recibe únicamente la fotografía de platform.agent_snapshot():
 * conteos, montos y códigos seudónimos (P-xxxxxx, PR-xxxxxx). Si no hay modelo
 * configurado, o la respuesta falla o no pasa el filtro de privacidad, se usa
 * el informe automático de este archivo, que no depende de la IA.
 */
import { z } from "zod";

const n = z.coerce.number();
export const AgentSnapshot = z.object({
  generated_at: z.string(),
  date_chile: z.string(),
  agenda_next_7d: z.record(z.string(), n).default({}),
  unconfirmed_next_48h: n.default(0),
  last_7d: z.object({ completed: n, no_show: n, cancelled_late: n }),
  overdue_payments: z.object({
    count: n,
    total_clp: n,
    oldest: z.array(z.object({
      patient: z.string().nullable(),
      amount_clp: n,
      days_overdue: n,
      status: z.string(),
      gateway: z.string(),
      installment: n.nullable(),
    })).default([]),
  }),
  practitioners_next_7d: z.array(z.object({
    code: z.string(),
    profession: z.string(),
    available_h: n,
    booked_h: n,
    occupancy_pct: n.nullable(),
  })).default([]),
  open_incidents: z.record(z.string(), z.object({ n, oldest_h: n })).default({}),
  notices_failed_7d: n.default(0),
  safety_open: z.object({ count: n, oldest_h: n.nullable() }),
  episodes_without_signed_plan_21d: z.array(z.object({ practitioner: z.string(), count: n })).default([]),
  payouts_pending_clp: n.default(0),
});
export type AgentSnapshot = z.infer<typeof AgentSnapshot>;

/** Umbral bajo el cual un profesional con horas disponibles aparece como "agenda con espacio". */
export const LOW_OCCUPANCY_PCT = 30;

const clp = (v: number) => `$${Math.round(v).toLocaleString("es-CL")}`;
const plural = (k: number, one: string, many: string) => `${k.toLocaleString("es-CL")} ${k === 1 ? one : many}`;

const incidentText: Record<string, string> = {
  WHATSAPP_PERMANENT_ERROR: "WhatsApp con error permanente",
  WHATSAPP_RETRIES_EXHAUSTED: "WhatsApp con reintentos agotados",
  EMAIL_FAILED: "correo fallido",
  NO_CONTACT: "paciente sin datos de contacto",
};

export interface Finding {
  priority: 1 | 2 | 3;
  text: string;
}

/** Hallazgos ordenados por prioridad (1 = hoy). Determinista: es la base del informe sin IA y de las pruebas. */
export function findings(s: AgentSnapshot): Finding[] {
  const out: Finding[] = [];
  if (s.safety_open.count > 0) {
    out.push({ priority: 1, text: `Hay ${plural(s.safety_open.count, "alerta de seguridad abierta", "alertas de seguridad abiertas")}` +
      `${s.safety_open.oldest_h != null ? ` (la más antigua, de hace ${s.safety_open.oldest_h} h)` : ""}. Corresponde al equipo clínico; verificar que esté asignada.` });
  }
  if (s.unconfirmed_next_48h > 0) {
    out.push({ priority: 1, text: `${plural(s.unconfirmed_next_48h, "hora", "horas")} de las próximas 48 h sin confirmar.` });
  }
  if (s.overdue_payments.count > 0) {
    const worst = s.overdue_payments.oldest[0];
    out.push({ priority: 2, text: `${plural(s.overdue_payments.count, "cobro vencido", "cobros vencidos")} por ${clp(s.overdue_payments.total_clp)}` +
      `${worst ? `; el más antiguo (${worst.patient ?? "sin paciente"}) lleva ${worst.days_overdue} días` : ""}.` });
  }
  const incidents = Object.entries(s.open_incidents);
  if (incidents.length > 0) {
    const total = incidents.reduce((a, [, v]) => a + v.n, 0);
    const detail = incidents.map(([k, v]) => `${v.n} de ${incidentText[k] ?? k}`).join(", ");
    out.push({ priority: 2, text: `${plural(total, "incidencia de operación abierta", "incidencias de operación abiertas")}: ${detail}.` });
  }
  if (s.notices_failed_7d > 0) {
    out.push({ priority: 2, text: `${plural(s.notices_failed_7d, "aviso a pacientes falló", "avisos a pacientes fallaron")} en los últimos 7 días.` });
  }
  const low = s.practitioners_next_7d.filter((p) => p.available_h > 0 && (p.occupancy_pct ?? 0) < LOW_OCCUPANCY_PCT);
  if (low.length > 0) {
    out.push({ priority: 3, text: `Agenda con espacio (menos de ${LOW_OCCUPANCY_PCT} % ocupado en 7 días): ` +
      low.map((p) => `${p.code} (${p.profession}, ${p.booked_h} de ${p.available_h} h)`).join("; ") + "." });
  }
  const noBlocks = s.practitioners_next_7d.filter((p) => p.available_h === 0);
  if (noBlocks.length > 0) {
    out.push({ priority: 3, text: `Sin horario publicado para los próximos 7 días: ${noBlocks.map((p) => p.code).join(", ")}.` });
  }
  if (s.episodes_without_signed_plan_21d.length > 0) {
    out.push({ priority: 3, text: "Episodios abiertos hace más de 21 días sin plan clínico firmado: " +
      s.episodes_without_signed_plan_21d.map((e) => `${e.practitioner} (${e.count})`).join(", ") + "." });
  }
  if (s.last_7d.no_show > 0 || s.last_7d.cancelled_late > 0) {
    out.push({ priority: 3, text: `Semana pasada: ${plural(s.last_7d.no_show, "inasistencia", "inasistencias")} y ` +
      `${plural(s.last_7d.cancelled_late, "cancelación tardía", "cancelaciones tardías")} sobre ${plural(s.last_7d.completed, "sesión realizada", "sesiones realizadas")}.` });
  }
  return out.sort((a, b) => a.priority - b.priority);
}

const priorityTitle = { 1: "Para hoy", 2: "Esta semana", 3: "Para revisar" } as const;

/** Informe automático, sin IA. */
export function fallbackReport(s: AgentSnapshot): string {
  const f = findings(s);
  const lines = [`## Informe del ${s.date_chile}`, ""];
  if (f.length === 0) {
    lines.push("Sin pendientes administrativos detectados.", "");
  } else {
    for (const p of [1, 2, 3] as const) {
      const group = f.filter((x) => x.priority === p);
      if (group.length === 0) continue;
      lines.push(`### ${priorityTitle[p]}`, "", ...group.map((x) => `- ${x.text}`), "");
    }
  }
  const agenda = Object.values(s.agenda_next_7d).reduce((a, b) => a + b, 0);
  lines.push("### Cifras", "", `- Horas agendadas en los próximos 7 días: ${agenda.toLocaleString("es-CL")}.`,
    `- Liquidaciones a profesionales pendientes de pago: ${clp(s.payouts_pending_clp)}.`);
  return lines.join("\n").trim();
}

export const SYSTEM_PROMPT = `Eres el asistente de gestión administrativa de Koinonos, un centro de salud mental en Chile. \
Cada mañana recibes una fotografía de datos administrativos en JSON y escribes un informe breve para la dirección.

Cómo escribir:
- Español de Chile, registro profesional y claro. Sin saludos ni despedidas.
- Empieza con "## Informe del <fecha>" y luego secciones "### Para hoy", "### Esta semana" y "### Para revisar"; omite las vacías.
- Cada punto es una viñeta con el hecho, la cifra y una acción concreta sugerida para el equipo administrativo.
- Termina con "### Cifras" con dos o tres datos de contexto.
- Máximo 250 palabras.

Reglas:
- Usa solo los datos del JSON. No inventes cifras, causas ni nombres.
- Pacientes y profesionales aparecen con códigos (P-xxxxxx, PR-xxxxxx). Escríbelos tal cual; nunca intentes adivinar quiénes son.
- Las alertas de seguridad (safety_open) las atiende exclusivamente el equipo clínico: menciónalas primero y sugiere solo verificar que estén asignadas. Nunca sugieras que el personal administrativo contacte al paciente por ese motivo.
- No des recomendaciones clínicas.
- Si un dato está en cero o vacío, no lo menciones salvo en "Cifras".`;

export function userPrompt(s: AgentSnapshot): string {
  return `Fotografía de datos de hoy (JSON):\n\n${JSON.stringify(s)}\n\nEscribe el informe.`;
}

const RUT = /\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /\+?56\s?9\s?\d{4}\s?\d{4}/;

/**
 * Filtro de salida: el informe del modelo se descarta si trae algo con forma
 * de RUT, correo o celular (no debería, porque no los recibe), si está vacío
 * o si no respeta el formato pedido.
 */
export function acceptModelReport(text: string): { ok: true; text: string } | { ok: false; reason: string } {
  const t = text.trim();
  if (t.length < 20) return { ok: false, reason: "EMPTY" };
  if (RUT.test(t) || EMAIL.test(t) || PHONE.test(t)) return { ok: false, reason: "PII_PATTERN" };
  if (!t.startsWith("## ")) return { ok: false, reason: "FORMAT" };
  return { ok: true, text: t.slice(0, 6000) };
}
