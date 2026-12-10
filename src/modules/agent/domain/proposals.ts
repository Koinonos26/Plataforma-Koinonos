/**
 * Agente de gestión, etapa 2: propuestas en bandeja.
 *
 * Regla aprobada por Rodrigo (09-12-2026): el agente propone y una persona
 * aprueba. En esta etapa aprobar solo deja constancia; nada se envía.
 *
 * Las propuestas se arman con plantillas fijas a partir de los candidatos de
 * platform.agent_proposal_candidates(). El modelo de IA no interviene aquí:
 * así el texto es predecible y no hay forma de que invente datos.
 * Los borradores usan códigos seudónimos y marcadores ({nombre}); los datos
 * reales se completarían recién al enviar, en la etapa 3.
 */
import { z } from "zod";

const n = z.coerce.number();

export const ProposalKind = z.enum([
  "CALL_TO_CONFIRM", "PAYMENT_REMINDER", "PUBLISH_SCHEDULE", "SIGN_PLAN_REMINDER", "REVIEW_INCIDENTS", "SAFETY_ASSIGNMENT_CHECK",
]);
export type ProposalKind = z.infer<typeof ProposalKind>;
export type Audience = "PATIENT" | "PRACTITIONER" | "STAFF" | "CLINICAL_LEAD";

const base = { entity_type: z.string().nullable(), entity_id: z.string().nullable(), target_code: z.string().nullable() };

export const Candidate = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("CALL_TO_CONFIRM"), ...base,
    facts: z.object({ starts_at: z.string(), starts_local: z.string(), practitioner: z.string(), modality: z.string() }) }),
  z.object({ kind: z.literal("PAYMENT_REMINDER"), ...base,
    facts: z.object({ amount_clp: n, days_overdue: n, due_local: z.string(), installment: n.nullable(), patient_overdue_count: n, patient_overdue_clp: n }) }),
  z.object({ kind: z.literal("PUBLISH_SCHEDULE"), ...base, facts: z.object({ profession: z.string() }) }),
  z.object({ kind: z.literal("SIGN_PLAN_REMINDER"), ...base, facts: z.object({ count: n }) }),
  z.object({ kind: z.literal("REVIEW_INCIDENTS"), ...base, facts: z.object({ incident_kind: z.string(), count: n, oldest_h: n }) }),
  z.object({ kind: z.literal("SAFETY_ASSIGNMENT_CHECK"), ...base, facts: z.object({ count: n, oldest_h: n }) }),
]);
export type Candidate = z.infer<typeof Candidate>;
export const Candidates = z.array(Candidate);

export interface ProposalDraft {
  kind: ProposalKind;
  audience: Audience;
  entityType: string | null;
  entityId: string | null;
  targetCode: string | null;
  title: string;
  draftMd: string;
  rationale: string;
  dedupKey: string;
  expiresAt: Date;
}

/** Días en que una propuesta igual no se repite. Las de seguridad e incidencias se repiten a diario mientras sigan abiertas. */
export const DEDUP_DAYS: Record<ProposalKind, number> = {
  CALL_TO_CONFIRM: 7, PAYMENT_REMINDER: 7, PUBLISH_SCHEDULE: 7, SIGN_PLAN_REMINDER: 7, REVIEW_INCIDENTS: 1, SAFETY_ASSIGNMENT_CHECK: 1,
};

const DAY = 86_400_000;
const clp = (v: number) => `$${Math.round(v).toLocaleString("es-CL")}`;
const plural = (k: number, one: string, many: string) => `${k.toLocaleString("es-CL")} ${k === 1 ? one : many}`;
const modalityText: Record<string, string> = { ONLINE: "en línea", FLEX_BOX_SANTIAGO: "presencial, Santiago", SMA_GROUP: "grupal", ON_SITE: "presencial" };
const incidentText: Record<string, string> = {
  WHATSAPP_PERMANENT_ERROR: "WhatsApp con error permanente",
  WHATSAPP_RETRIES_EXHAUSTED: "WhatsApp con reintentos agotados",
  EMAIL_FAILED: "correo fallido",
  NO_CONTACT: "paciente sin datos de contacto",
};

/** Convierte un candidato en propuesta con texto fijo. `now` se inyecta para las pruebas. */
export function buildProposal(c: Candidate, now: Date): ProposalDraft {
  const common = { kind: c.kind, entityType: c.entity_type, entityId: c.entity_id, targetCode: c.target_code };
  const week = new Date(now.getTime() + 7 * DAY);
  switch (c.kind) {
    case "CALL_TO_CONFIRM": {
      const [date, time] = c.facts.starts_local.split(" ");
      const mod = modalityText[c.facts.modality] ?? "";
      return { ...common, audience: "STAFF",
        title: `Llamar a ${c.target_code} para confirmar su hora del ${date} a las ${time}`,
        draftMd: `Guion de llamada: "Hola, {nombre}, le llamamos de Koinonos para confirmar su hora del ${date} a las ${time}` +
          `${mod ? ` (${mod})` : ""}. ¿Podrá asistir? Si necesita cambiarla, podemos ofrecerle otra hora."`,
        rationale: `La hora con ${c.facts.practitioner} sigue sin confirmar a menos de 48 horas.`,
        dedupKey: `${c.kind}:${c.entity_id}`, expiresAt: new Date(c.facts.starts_at) };
    }
    case "PAYMENT_REMINDER": {
      const f = c.facts;
      const extra = f.patient_overdue_count > 1 ? ` Tiene ${plural(f.patient_overdue_count, "cobro vencido", "cobros vencidos")} por ${clp(f.patient_overdue_clp)} en total.` : "";
      return { ...common, audience: "PATIENT",
        title: `Recordar a ${c.target_code} un pago pendiente de ${clp(f.amount_clp)} (${f.days_overdue} días)`,
        draftMd: `Hola, {nombre}. Te escribimos de Koinonos. Registramos un pago pendiente de ${clp(f.amount_clp)}` +
          `${f.installment != null ? ` (cuota ${f.installment})` : ""} con vencimiento el ${f.due_local}. ` +
          "Si ya lo pagaste, no consideres este mensaje. Si necesitas otra forma de pago o tienes dudas, responde y te ayudamos.",
        rationale: `Vencido hace ${f.days_overdue} días.${extra} El recordatorio no modifica el cobro.`,
        dedupKey: `${c.kind}:${c.entity_id}`, expiresAt: week };
    }
    case "PUBLISH_SCHEDULE":
      return { ...common, audience: "PRACTITIONER",
        title: `Pedir a ${c.target_code} (${c.facts.profession}) que publique su horario`,
        draftMd: "Hola, {nombre}. No vemos horario publicado en la plataforma para los próximos 7 días. " +
          "¿Puedes cargar tus bloques disponibles en Agenda? Si estás con licencia o vacaciones, avísanos y lo dejamos registrado.",
        rationale: "Sin horario publicado, los pacientes no pueden reservar con este profesional.",
        dedupKey: `${c.kind}:${c.entity_id}`, expiresAt: week };
    case "SIGN_PLAN_REMINDER":
      return { ...common, audience: "PRACTITIONER",
        title: `Recordar a ${c.target_code} ${plural(c.facts.count, "episodio", "episodios")} sin plan firmado`,
        draftMd: `Hola, {nombre}. Tienes ${plural(c.facts.count, "episodio abierto", "episodios abiertos")} hace más de 21 días ` +
          "sin plan de tratamiento firmado en la plataforma. Cuando puedas, revisa la sección Episodios.",
        rationale: "Recordatorio administrativo de proceso. No incluye información clínica.",
        dedupKey: `${c.kind}:${c.entity_id}`, expiresAt: week };
    case "REVIEW_INCIDENTS": {
      const label = incidentText[c.facts.incident_kind] ?? c.facts.incident_kind;
      return { ...common, audience: "STAFF",
        title: `Revisar ${plural(c.facts.count, "incidencia", "incidencias")} de ${label}`,
        draftMd: `Tarea para el equipo administrativo: revisar en Operaciones ${plural(c.facts.count, "incidencia abierta", "incidencias abiertas")} ` +
          `de ${label}. La más antigua lleva ${c.facts.oldest_h} horas.`,
        rationale: "Llevan más de 24 horas abiertas.",
        dedupKey: `${c.kind}:${c.facts.incident_kind}:${now.toISOString().slice(0, 10)}`, expiresAt: new Date(now.getTime() + DAY) };
    }
    case "SAFETY_ASSIGNMENT_CHECK":
      return { ...common, audience: "CLINICAL_LEAD", targetCode: null,
        title: `Confirmar con el equipo clínico que ${plural(c.facts.count, "alerta de seguridad esté asignada", "alertas de seguridad estén asignadas")}`,
        draftMd: `Nota interna para la dirección clínica: hay ${plural(c.facts.count, "alerta de seguridad abierta", "alertas de seguridad abiertas")} ` +
          `(la más antigua, de hace ${c.facts.oldest_h} horas). Por favor confirmar que cada una tiene un profesional a cargo.`,
        rationale: "Las alertas de seguridad las atiende solo el equipo clínico. El agente nunca propone contactar al paciente por este motivo.",
        dedupKey: `${c.kind}:${now.toISOString().slice(0, 10)}`, expiresAt: new Date(now.getTime() + DAY) };
  }
}

const RUT = /\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /\+?56\s?9\s?\d{4}\s?\d{4}/;

/** Última barrera: una propuesta con algo con forma de RUT, correo o celular no se guarda. */
export function proposalIsClean(p: ProposalDraft): boolean {
  const t = `${p.title}\n${p.draftMd}\n${p.rationale}`;
  return !(RUT.test(t) || EMAIL.test(t) || PHONE.test(t));
}

/** Arma las propuestas, quita las repetidas y las que no pasan el filtro. */
export function planProposals(candidates: Candidate[], recentDedupKeys: Set<string>, now: Date): ProposalDraft[] {
  const out: ProposalDraft[] = [];
  const seen = new Set(recentDedupKeys);
  for (const c of candidates) {
    const p = buildProposal(c, now);
    if (seen.has(p.dedupKey) || p.expiresAt <= now || !proposalIsClean(p)) continue;
    seen.add(p.dedupKey);
    out.push(p);
  }
  return out;
}

export const audienceText: Record<Audience, string> = {
  PATIENT: "Mensaje a paciente", PRACTITIONER: "Mensaje a profesional", STAFF: "Tarea del equipo", CLINICAL_LEAD: "Nota a dirección clínica",
};
