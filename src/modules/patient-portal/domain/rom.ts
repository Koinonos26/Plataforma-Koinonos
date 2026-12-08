/**
 * Puntuación de instrumentos ROM y alerta temprana de deterioro.
 *
 * PHQ-9 (Kroenke, Spitzer y Williams, 2001): 9 ítems 0–3, total 0–27.
 *   Bandas: 0–4 mínima, 5–9 leve, 10–14 moderada, 15–19 moderadamente severa, 20–27 severa.
 * GAD-7 (Spitzer et al., 2006): 7 ítems 0–3, total 0–21.
 *   Bandas: 0–4 mínima, 5–9 leve, 10–14 moderada, 15–21 severa.
 * BAT-12 (Burnout Assessment Tool, versión breve; Schaufeli et al., 2020):
 *   12 ítems 1–5 en 4 subescalas de 3 ítems (agotamiento, distancia mental,
 *   deterioro cognitivo, deterioro emocional). Se informa el promedio (1–5).
 *   No se aplican puntos de corte clínicos: los publicados dependen de la
 *   población de normación y no hay normas chilenas validadas en este sistema.
 *
 * Límites: son instrumentos de cribado y seguimiento, no de diagnóstico.
 */

export type RomInstrument = "PHQ9" | "GAD7" | "BAT12";

export interface RomScore {
  instrument: RomInstrument;
  total: number;
  /** Rango posible del total (para graficar). */
  range: [number, number];
  band: string | null;
  /** Solo BAT-12: promedios por subescala. */
  subscales?: Record<"exhaustion" | "mentalDistance" | "cognitive" | "emotional", number>;
  /** Solo PHQ-9: ítem 9 (pensamientos de muerte o autolesión). */
  item9?: number;
}

const spec = {
  PHQ9: { items: 9, min: 0, max: 3 },
  GAD7: { items: 7, min: 0, max: 3 },
  BAT12: { items: 12, min: 1, max: 5 },
} as const;

export function validateItems(instrument: RomInstrument, items: number[]): void {
  const s = spec[instrument];
  if (items.length !== s.items) throw new Error(`${instrument} requiere ${s.items} respuestas`);
  if (items.some((v) => !Number.isInteger(v) || v < s.min || v > s.max)) {
    throw new Error(`${instrument}: cada respuesta debe estar entre ${s.min} y ${s.max}`);
  }
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function phq9Band(total: number): string {
  if (total <= 4) return "mínima";
  if (total <= 9) return "leve";
  if (total <= 14) return "moderada";
  if (total <= 19) return "moderadamente severa";
  return "severa";
}

export function gad7Band(total: number): string {
  if (total <= 4) return "mínima";
  if (total <= 9) return "leve";
  if (total <= 14) return "moderada";
  return "severa";
}

export function scoreRom(instrument: RomInstrument, items: number[]): RomScore {
  validateItems(instrument, items);
  if (instrument === "PHQ9") {
    const total = items.reduce((a, b) => a + b, 0);
    return { instrument, total, range: [0, 27], band: phq9Band(total), item9: items[8]! };
  }
  if (instrument === "GAD7") {
    const total = items.reduce((a, b) => a + b, 0);
    return { instrument, total, range: [0, 21], band: gad7Band(total) };
  }
  // BAT-12: el total guardado es la suma (12–60); el promedio se deriva.
  const total = items.reduce((a, b) => a + b, 0);
  return {
    instrument,
    total,
    range: [12, 60],
    band: null,
    subscales: {
      exhaustion: round1(mean(items.slice(0, 3))),
      mentalDistance: round1(mean(items.slice(3, 6))),
      cognitive: round1(mean(items.slice(6, 9))),
      emotional: round1(mean(items.slice(9, 12))),
    },
  };
}

export const bat12Mean = (total: number) => round1(total / 12);

/* -------------------------------------------------------------------------- */
/* Alerta temprana                                                             */
/* -------------------------------------------------------------------------- */

export interface EarlyWarningInput {
  instrument: RomInstrument;
  sessionNumber: number;
  score: RomScore;
  /** Total de la línea base (sesión 1) del mismo instrumento, si existe. */
  baselineTotal: number | null;
  config: { worseningDeltaPoints: number; evaluatedAtSession: number; phq9Item9Threshold: number };
}

export interface EarlyWarning {
  reason: "PHQ9_ITEM9_POSITIVE" | "WORSENING_DELTA";
  instrument: RomInstrument;
  baseline: number | null;
  current: number;
}

/**
 * Reglas (configuración rom.earlyWarning):
 *  - PHQ-9 ítem 9 ≥ 1 en cualquier medición → alerta siempre.
 *  - PHQ-9 o GAD-7 que empeoran ≥ 4 puntos respecto de la línea base en la sesión 5.
 */
export function detectEarlyWarnings(i: EarlyWarningInput): EarlyWarning[] {
  const out: EarlyWarning[] = [];
  if (i.instrument === "PHQ9" && (i.score.item9 ?? 0) >= i.config.phq9Item9Threshold) {
    out.push({ reason: "PHQ9_ITEM9_POSITIVE", instrument: "PHQ9", baseline: i.score.item9 ?? null, current: i.score.item9 ?? 0 });
  }
  if (
    (i.instrument === "PHQ9" || i.instrument === "GAD7") &&
    i.sessionNumber === i.config.evaluatedAtSession &&
    i.baselineTotal !== null &&
    i.score.total - i.baselineTotal >= i.config.worseningDeltaPoints
  ) {
    out.push({ reason: "WORSENING_DELTA", instrument: i.instrument, baseline: i.baselineTotal, current: i.score.total });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* "Mi Camino de Bienestar"                                                    */
/* -------------------------------------------------------------------------- */

export interface CaminoPoint {
  session: number;
  total: number;
}

export interface CaminoSeries {
  instrument: RomInstrument;
  label: string;
  range: [number, number];
  points: CaminoPoint[];
  /** Diferencia entre la última medición y la línea base (negativo = menos síntomas). */
  change: number | null;
}

const labels: Record<RomInstrument, string> = {
  PHQ9: "Ánimo (PHQ-9)",
  GAD7: "Ansiedad (GAD-7)",
  BAT12: "Desgaste (BAT-12)",
};
const ranges: Record<RomInstrument, [number, number]> = { PHQ9: [0, 27], GAD7: [0, 21], BAT12: [12, 60] };

export function buildCamino(
  rows: { instrument: RomInstrument; sessionNumber: number; totalScore: number | null }[],
): CaminoSeries[] {
  return (["PHQ9", "GAD7", "BAT12"] as const).map((instrument) => {
    const points = rows
      .filter((r) => r.instrument === instrument && r.totalScore !== null)
      .map((r) => ({ session: r.sessionNumber, total: r.totalScore! }))
      .sort((a, b) => a.session - b.session);
    const change = points.length >= 2 ? points[points.length - 1]!.total - points[0]!.total : null;
    return { instrument, label: labels[instrument], range: ranges[instrument], points, change };
  });
}

/** Mensaje motivador sin juicios clínicos (los síntomas pueden fluctuar). */
export function caminoMessage(series: CaminoSeries[]): string {
  const withChange = series.filter((s) => s.change !== null);
  if (withChange.length === 0) return "Cuando complete su segunda medición, aquí verá cómo ha cambiado desde el inicio.";
  const better = withChange.filter((s) => s.change! < 0);
  if (better.length === withChange.length) return "Sus mediciones muestran menos malestar que al inicio. Siga así: cada sesión cuenta.";
  if (better.length > 0) return "Hay avances en algunas áreas. Converse con su terapeuta sobre lo que aún le cuesta.";
  return "El camino no siempre es en línea recta. Su terapeuta revisará estas mediciones con usted en la próxima sesión.";
}
