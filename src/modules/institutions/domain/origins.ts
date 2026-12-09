/**
 * Puerta de entrada por institución (enlace de convenio) y origen del paciente.
 * Reglas puras, sin base de datos.
 */
import type { EntryChannel } from "@/modules/triage/domain/engine";

export type OrgKind = "CONVENIO_UNION_CHILENA" | "SCHOOL" | "CHURCH_FIELD" | "COMPANY" | "UNIVERSITY" | "CLINIC" | "WEBINAR";

export const orgKindLabel: Record<OrgKind, string> = {
  CONVENIO_UNION_CHILENA: "Convenio Unión Chilena",
  SCHOOL: "Colegio",
  CHURCH_FIELD: "Campo",
  COMPANY: "Empresa",
  UNIVERSITY: "Universidad",
  CLINIC: "Clínica",
  WEBINAR: "Webinar",
};

/** Canal del triaje según el tipo de institución del enlace. */
export function channelForKind(kind: string): EntryChannel {
  if (kind === "SCHOOL") return "COLEGIO_ADVENTISTA";
  if (kind === "CONVENIO_UNION_CHILENA") return "CONVENIO_UNION";
  if (kind === "WEBINAR") return "QR_WEBINAR";
  return "CONVENIO_INSTITUCION";
}

export const channelLabel: Record<EntryChannel, string> = {
  LIBRE: "Acceso libre",
  CONVENIO_UNION: "Convenio Unión Chilena",
  COLEGIO_ADVENTISTA: "Colegio",
  QR_WEBINAR: "QR de webinar",
  CONVENIO_INSTITUCION: "Enlace de convenio",
};

/** Texto de la página del enlace según quién lo usa. */
export function audienceText(kind: string): string {
  if (kind === "SCHOOL") return "Para estudiantes, apoderados y familias del colegio.";
  if (kind === "COMPANY" || kind === "UNIVERSITY" || kind === "CLINIC") return "Para trabajadores y sus familias.";
  if (kind === "CHURCH_FIELD" || kind === "CONVENIO_UNION_CHILENA") return "Para pastores, colaboradores y sus familias.";
  return "Para las personas de la institución y sus familias.";
}

export interface OriginRow {
  source: "CONVENIO" | "FAST_TRACK" | "BOLSA" | "RETORNO_TRABAJO";
  orgName: string | null;
  orgKind: string | null;
  detail: string | null;
  since: Date;
}

export interface OriginView {
  title: string;
  text: string;
  since: Date;
}

/** Convierte las filas de clinical_core.patient_origins() en texto para la ficha. */
export function describeOrigin(o: OriginRow): OriginView {
  const who = o.orgName;
  switch (o.source) {
    case "FAST_TRACK":
      return { title: "Derivación Fast-Track del colegio", text: `${who ?? "Colegio"} · código ${o.detail ?? ""}`.trim(), since: o.since };
    case "CONVENIO": {
      const channel = channelLabel[(o.detail ?? "LIBRE") as EntryChannel] ?? o.detail ?? "";
      return { title: "Tamizaje por convenio", text: who ? `${who} · ${channel}` : channel, since: o.since };
    }
    case "BOLSA": {
      const [funding, no] = (o.detail ?? "").split(":");
      return { title: funding === "PAE_BAG" ? "Bolsa pastoral PAE" : "Bolsa institucional", text: `Bolsa N° ${no ?? "?"} (anónima: la institución no sabe quién la usa)`, since: o.since };
    }
    case "RETORNO_TRABAJO": {
      const [consent, status] = (o.detail ?? "").split(":");
      const st = status === "OPEN" ? "en curso" : status === "COMPLETED" ? "completado" : status === "CANCELLED" ? "cancelado" : "intervención terminada";
      const c = consent === "CON_CONSENTIMIENTO" ? "autorizó informar el avance al empleador" : "no ha autorizado informar al empleador";
      return { title: "Retorno al Trabajo", text: `${who ?? "Empleador sin registrar"} · ${st} · ${c}`, since: o.since };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Paso 3: retorno de estado a la institución                                  */
/* -------------------------------------------------------------------------- */

/** Los únicos estados que una institución puede ver, con autorización vigente. */
export type ShareStatus = "HORA_AGENDADA" | "EN_ATENCION" | "ALTA";

export const shareStatusLabel: Record<ShareStatus, string> = {
  HORA_AGENDADA: "Hora agendada",
  EN_ATENCION: "En atención",
  ALTA: "Alta",
};

export const shareStatusHelp: Record<ShareStatus, string> = {
  HORA_AGENDADA: "Tiene una primera hora reservada.",
  EN_ATENCION: "Ya inició sus sesiones.",
  ALTA: "Terminó su proceso de atención.",
};

export function isShareStatus(s: unknown): s is ShareStatus {
  return s === "HORA_AGENDADA" || s === "EN_ATENCION" || s === "ALTA";
}

/** Texto de la autorización que lee el paciente o su representante. */
export function shareConsentText(orgName: string, isSelf: boolean): string {
  const quien = isSelf ? "tu" : "su";
  return `${orgName} verá solo ${quien} nombre y uno de estos estados: hora agendada, en atención o alta. ` +
    `No verá fechas de sesión, profesional, diagnóstico, respuestas ni lo conversado. Puedes retirar la autorización cuando quieras.`;
}
