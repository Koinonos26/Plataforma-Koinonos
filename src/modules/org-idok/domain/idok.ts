/**
 * IDOK-42: reglas puras del instrumento.
 *
 * Bloques y orientación de la escala (1 a 5, ítems invertidos ya corregidos
 * por la base):
 *   BAT-12        agotamiento (Burnout Assessment Tool)  → más alto, peor
 *   AWS-12        áreas de la vida laboral               → más alto, mejor
 *   HoL-8         liderazgo humilde (solo colaboradores) → más alto, mejor
 *   Rumor/Karin   clima de rumor y Ley Karin             → más alto, peor
 *   Pastoral-5    rama pastoral (pastores y esposas)     → más alto, mejor
 *
 * Los textos de los ítems en la base son una redacción de trabajo
 * (status = 'DRAFT_WORKING_COPY', instrument_version 'v0.9-draft') hasta cargar las versiones oficiales o licenciadas.
 */
import { z } from "zod";

export const idokBlocks = ["BAT12", "AWS12", "HOL8", "RUMOR_KARIN", "PASTORAL"] as const;
export type IdokBlock = (typeof idokBlocks)[number];

export const respondentTypes = ["COLLABORATOR", "LEADER", "PASTOR", "PASTOR_SPOUSE"] as const;
export type RespondentType = (typeof respondentTypes)[number];

export const blockLabel: Record<IdokBlock, string> = {
  BAT12: "Agotamiento (BAT-12)",
  AWS12: "Áreas de la vida laboral (AWS-12)",
  HOL8: "Liderazgo humilde (HoL-8)",
  RUMOR_KARIN: "Rumor y Ley Karin",
  PASTORAL: "Rama pastoral",
};

export const respondentLabel: Record<RespondentType, string> = {
  COLLABORATOR: "Colaborador o colaboradora",
  LEADER: "Jefatura o liderazgo",
  PASTOR: "Pastor",
  PASTOR_SPOUSE: "Esposa o esposo de pastor",
};

/** true: un promedio más alto indica más riesgo. */
export const higherIsWorse: Record<IdokBlock, boolean> = {
  BAT12: true,
  AWS12: false,
  HOL8: false,
  RUMOR_KARIN: true,
  PASTORAL: false,
};

export type Band = "VERDE" | "AMARILLO" | "ROJO";
export const bandLabel: Record<Band, string> = { VERDE: "Verde", AMARILLO: "Amarillo", ROJO: "Rojo" };

/** Snapshot de cortes guardado en cada campaña (thresholds_json). */
export const Thresholds = z.object({
  decimals: z.number().int().min(0).max(3).default(1),
  cuts: z.array(z.object({ band: z.enum(["VERDE", "AMARILLO", "ROJO"]), min: z.number(), max: z.number() })).min(2),
});
export type Thresholds = z.infer<typeof Thresholds>;
export type CalibrationStatus = "PROVISIONAL" | "CALIBRATED";

/** Snapshot que se guarda al crear una campaña, desde koinonos.config.ts (nunca escrito en SQL ni en la UI). */
export function thresholdsSnapshot(cfg: { decimals: number; cuts: readonly { band: string; min: number; max: number }[] }) {
  return {
    scale: { min: 1, max: 5 },
    orientation: "RISK_HIGHER_IS_WORSE",
    decimals: cfg.decimals,
    cuts: cfg.cuts.map((c) => ({ band: c.band, min: c.min, max: c.max })),
  };
}

/**
 * Promedio orientado a riesgo (1–5): en BAT-12 y Rumor/Ley Karin ya lo es; en
 * los bloques donde más alto es mejor se invierte (6 − promedio).
 */
export function riskScore(block: IdokBlock, mean: number): number {
  return higherIsWorse[block] ? mean : 6 - mean;
}

/**
 * Banda de lectura según los cortes de la campaña. El puntaje de riesgo se
 * redondea a `decimals` (1 por defecto) y se ubica en el corte cuyo rango lo
 * contiene: con 1,0–2,2 / 2,3–3,3 / ≥ 3,4 no quedan huecos.
 */
export function band(block: IdokBlock, mean: number, t: Thresholds): Band {
  const f = 10 ** t.decimals;
  const risk = Math.round(riskScore(block, mean) * f) / f;
  const sorted = [...t.cuts].sort((a, b) => a.min - b.min);
  const hit = sorted.find((c) => risk >= c.min && risk <= c.max);
  if (hit) return hit.band;
  return risk < sorted[0]!.min ? sorted[0]!.band : sorted[sorted.length - 1]!.band;
}

export const calibrationNote = (minN: number) => `Cortes provisorios sujetos a calibración local (N >= ${minN})`;

/** ¿Debe responder este bloque el tipo de respondente? */
export function blockApplies(block: IdokBlock, type: RespondentType, includesPastoral: boolean): boolean {
  if (block === "HOL8") return type === "COLLABORATOR";
  if (block === "PASTORAL") return includesPastoral && (type === "PASTOR" || type === "PASTOR_SPOUSE");
  return true;
}

export interface FormItem { code: string; block: IdokBlock; text: string; min: number; max: number; collaboratorsOnly: boolean }
export interface SurveyForm {
  title: string; opensOn: string; closesOn: string; isOpen: boolean; includesPastoral: boolean;
  units: { id: string; label: string }[]; items: FormItem[];
}

export function itemsFor(form: Pick<SurveyForm, "items" | "includesPastoral">, type: RespondentType): FormItem[] {
  return form.items.filter((i) => blockApplies(i.block, type, form.includesPastoral));
}

export const qrTokenPattern = /^Q-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/;
export const QrToken = z.string().trim().toUpperCase().regex(qrTokenPattern);

export const IdokSubmission = z.object({
  unitId: z.uuid(),
  respondentType: z.enum(respondentTypes),
  answers: z.record(z.string().regex(/^[A-Z]{3}\d{2}$/), z.number().int().min(1).max(5)),
});
export type IdokSubmission = z.infer<typeof IdokSubmission>;

export const CreateCampaignInput = z.object({
  clientId: z.uuid(),
  title: z.string().trim().min(3).max(120),
  opensOn: z.iso.date(),
  closesOn: z.iso.date(),
  includesPastoral: z.boolean().default(false),
  units: z.array(z.string().trim().min(1).max(80)).min(1).max(60),
}).refine((v) => v.closesOn >= v.opensOn, { message: "El cierre debe ser posterior a la apertura.", path: ["closesOn"] })
  .refine((v) => new Set(v.units.map((u) => u.toLowerCase())).size === v.units.length, { message: "Hay unidades repetidas.", path: ["units"] });
export type CreateCampaignInput = z.infer<typeof CreateCampaignInput>;

export interface ReportRow { groupLabel: string; respondents: number; block: IdokBlock; blockRespondents: number; mean: number; mergedUnits: number }

export interface ReportGroup {
  label: string; respondents: number; mergedUnits: number;
  blocks: Partial<Record<IdokBlock, { mean: number; n: number; band: Band }>>;
}

/** Agrupa las filas del reporte por grupo, con la banda de lectura de cada bloque (cortes de la campaña). */
export function groupReport(rows: ReportRow[], t: Thresholds): ReportGroup[] {
  const out = new Map<string, ReportGroup>();
  for (const r of rows) {
    const g = out.get(r.groupLabel) ?? { label: r.groupLabel, respondents: r.respondents, mergedUnits: r.mergedUnits, blocks: {} };
    g.blocks[r.block] = { mean: r.mean, n: r.blockRespondents, band: band(r.block, r.mean, t) };
    out.set(r.groupLabel, g);
  }
  return [...out.values()];
}

/** Anclas de la escala 1–5 según el bloque. */
export const scaleAnchors: Record<IdokBlock, readonly [string, string, string, string, string]> = {
  BAT12: ["Nunca", "Rara vez", "A veces", "A menudo", "Siempre"],
  AWS12: ["Muy en desacuerdo", "En desacuerdo", "Ni de acuerdo ni en desacuerdo", "De acuerdo", "Muy de acuerdo"],
  HOL8: ["Muy en desacuerdo", "En desacuerdo", "Ni de acuerdo ni en desacuerdo", "De acuerdo", "Muy de acuerdo"],
  RUMOR_KARIN: ["Muy en desacuerdo", "En desacuerdo", "Ni de acuerdo ni en desacuerdo", "De acuerdo", "Muy de acuerdo"],
  PASTORAL: ["Muy en desacuerdo", "En desacuerdo", "Ni de acuerdo ni en desacuerdo", "De acuerdo", "Muy de acuerdo"],
};

/** Marca corta que la cookie de aviso guarda por campaña (últimos 4 caracteres del token). */
export const tokenMark = (token: string): string => token.trim().toUpperCase().slice(-4);
