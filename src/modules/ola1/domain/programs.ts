/**
 * Ola 1 · reglas puras de CRAFT, Retorno al Trabajo y Crisis y Duelo.
 * La base de datos es la autoridad (fechas, orden, precios); estas funciones
 * reproducen las mismas reglas para mostrar avance y validar formularios.
 */
import { z } from "zod";
import { ola1 } from "@/config/koinonos.config";

/* ------------------------------------------------------------------ CRAFT */

export const craftRelations = ["PAREJA", "MADRE_PADRE", "HIJO_HIJA", "HERMANO_HERMANA", "OTRO_FAMILIAR", "AMISTAD"] as const;
export const craftRelationLabel: Record<(typeof craftRelations)[number], string> = {
  PAREJA: "Pareja", MADRE_PADRE: "Madre o padre", HIJO_HIJA: "Hijo o hija", HERMANO_HERMANA: "Hermano o hermana",
  OTRO_FAMILIAR: "Otro familiar", AMISTAD: "Amistad cercana",
};
export const modalityLabel = { ONLINE: "En línea", PRESENCIAL: "Presencial", HIBRIDA: "Híbrida" } as const;

export const CreateCraftGroupInput = z.object({
  title: z.string().trim().min(3).max(120),
  startsOn: z.iso.date(),
  sessionsPlanned: z.number().int().min(4).max(24).default(ola1.craft.sessionsPlanned),
  capacity: z.number().int().min(4).max(ola1.craft.maxCapacity).default(ola1.craft.defaultCapacity),
  modality: z.enum(["ONLINE", "PRESENCIAL", "HIBRIDA"]).default("ONLINE"),
});
export const CraftSessionInput = z.object({ session: z.number().int().min(1).max(24), present: z.array(z.uuid()).max(14) });
export const CraftEnrollmentUpdate = z.object({ status: z.enum(["ACTIVE", "COMPLETED", "WITHDRAWN"]), engagedOn: z.iso.date().nullable().default(null) });
export const CraftJoinInput = z.object({ groupId: z.uuid(), patientId: z.uuid(), relation: z.enum(craftRelations) });
export const CraftEnrollInput = z.object({
  patientId: z.uuid(),
  relation: z.enum(craftRelations),
  /** Paciente del Plan S6 Libertad con quien la familia tiene vínculo activo (tarifa preferente). */
  s6PatientId: z.uuid().nullable().default(null),
}).refine((v) => v.s6PatientId !== v.patientId, { path: ["s6PatientId"], message: "El vínculo S6 debe ser con otra persona." });
export const CraftS6LinkInput = z.object({ s6PatientId: z.uuid().nullable() });

export type CraftPriceCode = keyof typeof ola1.craft.prices;
export const craftPriceLabel: Record<CraftPriceCode, string> = {
  CRAFT_GENERAL: "CRAFT Familias · tarifa general",
  CRAFT_S6_PREFERENTE: "CRAFT Familias · tarifa preferente (vínculo con Plan S6 Libertad)",
};
/** Tarifa de la inscripción: preferente solo con vínculo activo a un paciente del Plan S6. */
export function craftPrice(hasActiveS6Link: boolean) {
  const code: CraftPriceCode = hasActiveS6Link ? "CRAFT_S6_PREFERENTE" : "CRAFT_GENERAL";
  return { code, ...ola1.craft.prices[code] };
}

/* ---------------------------------------------------- Retorno al Trabajo */

export const rtwKinds = ["READINESS", "PSYCHOTHERAPY", "TRIPARTITE", "FOLLOWUP_30", "FOLLOWUP_60"] as const;
export type RtwKind = (typeof rtwKinds)[number];
export const rtwKindLabel: Record<RtwKind, string> = {
  READINESS: "Evaluación de preparación (psiquiatría o MEV)",
  PSYCHOTHERAPY: "Psicoterapia focalizada",
  TRIPARTITE: "Sesión tripartita con RR.HH. y jefatura",
  FOLLOWUP_30: "Seguimiento a 30 días",
  FOLLOWUP_60: "Seguimiento a 60 días",
};
export const rtwStatusLabel = { OPEN: "En curso", INTERVENTION_DONE: "Intervención completa, en seguimiento", COMPLETED: "Completado", CANCELLED: "Cancelado" } as const;

const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

/** Calendario del protocolo (el mismo que crea la base). */
export function rtwSchedule(startedOn: string): { kind: RtwKind; seq: number; dueOn: string }[] {
  const ends = addDays(startedOn, ola1.returnToWorkOms.weeks * 7 - 1);
  return [
    { kind: "READINESS", seq: 1, dueOn: addDays(startedOn, 6) },
    ...Array.from({ length: ola1.returnToWorkOms.components.psychotherapy }, (_, i) => ({ kind: "PSYCHOTHERAPY" as const, seq: i + 1, dueOn: addDays(startedOn, 7 * (i + 1) + 6) })),
    { kind: "TRIPARTITE", seq: 1, dueOn: addDays(startedOn, 20) },
    { kind: "TRIPARTITE", seq: 2, dueOn: addDays(startedOn, 48) },
    { kind: "FOLLOWUP_30", seq: 1, dueOn: addDays(ends, ola1.returnToWorkOms.followUpDays[0]) },
    { kind: "FOLLOWUP_60", seq: 1, dueOn: addDays(ends, ola1.returnToWorkOms.followUpDays[1]) },
  ];
}

export interface MilestoneState { kind: RtwKind; seq: number; dueOn: string; doneOn: string | null }

/** Próximo hito pendiente y si alguno está atrasado. */
export function rtwProgress(ms: MilestoneState[], today: string) {
  const core = ms.filter((m) => m.kind === "READINESS" || m.kind === "PSYCHOTHERAPY" || m.kind === "TRIPARTITE");
  const pending = [...ms].filter((m) => !m.doneOn).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  return {
    coreDone: core.filter((m) => m.doneOn).length,
    coreTotal: core.length,
    next: pending[0] ?? null,
    overdue: pending.filter((m) => m.dueOn < today).length,
  };
}

export const CreateRtwInput = z.object({
  patientId: z.uuid(),
  employerOrgId: z.uuid().nullable().default(null),
  startedOn: z.iso.date(),
});
export const RtwMilestoneInput = z.object({ kind: z.enum(rtwKinds), seq: z.number().int().min(1).max(6), appointmentId: z.uuid().nullable().default(null) });

/* --------------------------------------------------------- Crisis y Duelo */

export const crisisEvents = ["FALLECIMIENTO", "CONDUCTA_SUICIDA", "AGRESION", "EVENTO_TRAUMATICO", "OTRO"] as const;
export const crisisEventLabel: Record<(typeof crisisEvents)[number], string> = {
  FALLECIMIENTO: "Fallecimiento súbito", CONDUCTA_SUICIDA: "Intento o conducta suicida", AGRESION: "Agresión grave",
  EVENTO_TRAUMATICO: "Otro evento traumático", OTRO: "Otro",
};
export const crisisKinds = ["BRIEF_CONTAINMENT", "COMPLEX_DEPLOYMENT", "CUSTOM_DEPLOYMENT"] as const;
export type CrisisKind = (typeof crisisKinds)[number];
const cg = ola1.crisisGrief;
export const crisisKindLabel: Record<CrisisKind, string> = {
  BRIEF_CONTAINMENT: "Contención acotada (una sede)",
  COMPLEX_DEPLOYMENT: `Intervención compleja o multisede (${cg.complexDeploymentUfPerEvent} UF)`,
  CUSTOM_DEPLOYMENT: "Despliegue a medida (por cotizar)",
};
export const customReasons = ["MULTI_SEMANA", "TRASLADO_VIATICOS"] as const;
export const customReasonLabel: Record<(typeof customReasons)[number], string> = {
  MULTI_SEMANA: "Despliegue de varias semanas",
  TRASLADO_VIATICOS: "Traslado presencial con viáticos",
};
export type PricingStatus = "INCLUIDA_RETAINER" | "TARIFA_FIJA" | "POR_COTIZAR";
export const pricingStatusLabel: Record<PricingStatus, string> = {
  INCLUIDA_RETAINER: "Incluida en el retainer", TARIFA_FIJA: "Tarifa pre-acordada", POR_COTIZAR: "Por cotizar",
};

/**
 * Misma regla que clinical_core.crisis_pricing (la base es la fuente de verdad):
 * compleja o 2+ sedes → 60 UF; acotada con retainer → incluida hasta 2 por
 * período y 12 UF desde la 3ª; sin retainer → 15 UF; a medida → por cotizar.
 */
export function crisisPrice(input: { kind: CrisisKind; sites: number; hasRetainer: boolean; briefUsedInPeriod: number; includedInRetainer?: number }):
  { kind: CrisisKind; uf: number | null; status: PricingStatus } {
  if (input.kind === "CUSTOM_DEPLOYMENT") return { kind: input.kind, uf: null, status: "POR_COTIZAR" };
  if (input.kind === "COMPLEX_DEPLOYMENT" || input.sites >= 2) return { kind: "COMPLEX_DEPLOYMENT", uf: cg.complexDeploymentUfPerEvent, status: "TARIFA_FIJA" };
  if (!input.hasRetainer) return { kind: input.kind, uf: cg.briefOnDemandUf, status: "TARIFA_FIJA" };
  const included = input.includedInRetainer ?? cg.retainerIncludedInterventions;
  return input.briefUsedInPeriod < included
    ? { kind: input.kind, uf: 0, status: "INCLUIDA_RETAINER" }
    : { kind: input.kind, uf: cg.extraBriefWithRetainerUf, status: "TARIFA_FIJA" };
}

const RUT = /\b\d{1,2}\.?\d{3}\.?\d{3}-?[\dkK]\b/;
export const CrisisRequestInput = z.object({
  organizationId: z.uuid(),
  kind: z.enum(crisisKinds),
  customReason: z.enum(customReasons).nullable().default(null),
  eventType: z.enum(crisisEvents),
  sites: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  summary: z.string().trim().min(10).max(1000).refine((s) => !RUT.test(s), "No incluyas RUT ni nombres: describe el evento."),
}).refine((v) => (v.kind === "CUSTOM_DEPLOYMENT") === (v.customReason !== null), {
  path: ["customReason"], message: "Indica el motivo del despliegue a medida (y solo en ese caso).",
});
export const CrisisAdvanceInput = z.object({
  action: z.enum(["RESPOND", "RECLASSIFY", "CLOSE", "FOLLOWUP"]),
  kind: z.enum(crisisKinds).optional(),
  customReason: z.enum(customReasons).nullable().default(null),
});

export type SlaState = "CUMPLIDO" | "INCUMPLIDO" | "EN_PLAZO" | "VENCIDO";
export function slaState(dueAt: Date, firstResponseAt: Date | null, now = new Date()): SlaState {
  if (firstResponseAt) return firstResponseAt <= dueAt ? "CUMPLIDO" : "INCUMPLIDO";
  return now <= dueAt ? "EN_PLAZO" : "VENCIDO";
}
export const slaLabel: Record<SlaState, string> = { CUMPLIDO: "SLA cumplido", INCUMPLIDO: "SLA incumplido", EN_PLAZO: "En plazo", VENCIDO: "Plazo vencido" };

export const RetainerInput = z.object({ organizationId: z.uuid(), validFrom: z.iso.date(), validUntil: z.iso.date() })
  .refine((v) => v.validUntil > v.validFrom, { path: ["validUntil"], message: "La vigencia debe terminar después de comenzar." });

export const ContractInput = z.object({
  organizationId: z.uuid(),
  kind: z.enum(["PLAN_BASE", "COMBO"]),
  bagPublicNumber: z.number().int().positive().nullable().default(null),
  crisisRetainerId: z.uuid().nullable().default(null),
  validFrom: z.iso.date(),
  validUntil: z.iso.date(),
}).refine((v) => v.validUntil > v.validFrom, { path: ["validUntil"], message: "La vigencia debe terminar después de comenzar." })
  .refine((v) => v.kind === "PLAN_BASE" || v.crisisRetainerId !== null, { path: ["crisisRetainerId"], message: "El Combo requiere un retainer de crisis vigente." });
