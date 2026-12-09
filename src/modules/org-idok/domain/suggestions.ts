/**
 * Paso 5: del resultado IDOK-42 a una acción del catálogo Koinonos.
 *
 * Reglas puras y deliberadamente simples (PROVISIONALES, igual que los
 * cortes del instrumento): cada bloque en rojo sugiere una acción principal;
 * en amarillo, una acción preventiva. Se usan solo los grupos que el reporte
 * ya muestra (k >= 5), así que la sugerencia no revela nada nuevo.
 */
import { ola1 } from "@/config/koinonos.config";
import type { Band, IdokBlock, ReportGroup } from "./idok";

export type ActionCode =
  | "BOLSA_USAR" | "BOLSA_CONTRATAR" | "RETORNO_TRABAJO" | "CRISIS_DUELO"
  | "TALLER_DISENO_TRABAJO" | "TALLER_LIDERAZGO" | "LEY_KARIN_CLIMA" | "BOLSA_PAE_PASTORAL" | "PSICOEDUCACION";

export interface CatalogAction {
  code: ActionCode;
  title: string;
  what: string;
  /** Precio o condición tal como está en el catálogo; null si se cotiza. */
  price: string | null;
  /** Dónde se pide dentro de la plataforma, si existe. */
  href: "/institucional/organizaciones/programas" | "/institucional/organizaciones" | null;
}

const uf = (n: number) => `${n} UF`;

export const actionCatalog: Record<ActionCode, CatalogAction> = {
  BOLSA_USAR: {
    code: "BOLSA_USAR", title: "Difundir la bolsa de atención vigente",
    what: "Recordar a los equipos que tienen atenciones disponibles y cómo pedirlas. Quién la usa sigue siendo anónimo.",
    price: "Incluido en la bolsa contratada", href: "/institucional/organizaciones",
  },
  BOLSA_CONTRATAR: {
    code: "BOLSA_CONTRATAR", title: "Bolsa institucional de atenciones",
    what: "Créditos de psicoterapia y psiquiatría que los trabajadores usan sin que la institución sepa quién.",
    price: `${ola1.institutionalBag.discountPct} % de descuento sobre el valor de lista`, href: null,
  },
  RETORNO_TRABAJO: {
    code: "RETORNO_TRABAJO", title: "Retorno al Trabajo (OMS)",
    what: `Para quienes están con licencia por salud mental: ${ola1.returnToWorkOms.weeks} semanas con evaluación, psicoterapia y reuniones tripartitas.`,
    price: `$${ola1.returnToWorkOms.priceClpPerCase.toLocaleString("es-CL")} por caso`, href: "/institucional/organizaciones/programas",
  },
  CRISIS_DUELO: {
    code: "CRISIS_DUELO", title: "Crisis y Duelo",
    what: `Solo si el resultado responde a un evento crítico (accidente, fallecimiento, conflicto grave). Respuesta en ${ola1.crisisGrief.slaBusinessHours} horas hábiles.`,
    price: `Retainer ${uf(ola1.crisisGrief.retainerUfPerYear)} al año con ${ola1.crisisGrief.retainerIncludedInterventions} contenciones; sin retainer ${uf(ola1.crisisGrief.briefOnDemandUf)}`,
    href: "/institucional/organizaciones/programas",
  },
  TALLER_DISENO_TRABAJO: {
    code: "TALLER_DISENO_TRABAJO", title: "Taller de carga y diseño del trabajo con jefaturas",
    what: "Revisar con las jefaturas del grupo carga, control, reconocimiento y equidad (las áreas de AWS-12) y acordar 2 o 3 cambios medibles.",
    price: null, href: null,
  },
  TALLER_LIDERAZGO: {
    code: "TALLER_LIDERAZGO", title: "Taller de liderazgo humilde",
    what: "Formación práctica para jefaturas: escuchar, reconocer errores y dar crédito al equipo (las conductas que mide HoL-8).",
    price: null, href: null,
  },
  LEY_KARIN_CLIMA: {
    code: "LEY_KARIN_CLIMA", title: "Revisión de clima y protocolo Ley Karin",
    what: "Revisar el protocolo de prevención y el canal de denuncia, y una intervención de clima con el grupo afectado.",
    price: null, href: null,
  },
  BOLSA_PAE_PASTORAL: {
    code: "BOLSA_PAE_PASTORAL", title: "Bolsa PAE pastoral",
    what: "Atención anónima para pastores y sus familias, con facturación ciega.",
    price: null, href: null,
  },
  PSICOEDUCACION: {
    code: "PSICOEDUCACION", title: "Charla de autocuidado y prevención",
    what: "Sesión breve con el grupo para reconocer señales tempranas y saber dónde pedir ayuda. Repetir IDOK-42 en 6 meses.",
    price: null, href: null,
  },
};

export interface Suggestion {
  action: CatalogAction;
  /** Bloques que la motivan. */
  blocks: IdokBlock[];
  band: Exclude<Band, "VERDE">;
  /** Grupos del reporte que la motivan (sin "Total" si hay grupos específicos). */
  groups: string[];
}

export interface SuggestionContext {
  /** Créditos disponibles en bolsas vigentes de la institución. */
  bagCreditsLeft: number;
  programs: { rtw: boolean; crisis: boolean };
}

/** Acción principal por bloque en rojo. */
function redActions(block: IdokBlock, c: SuggestionContext): ActionCode[] {
  switch (block) {
    case "BAT12": return [c.bagCreditsLeft > 0 ? "BOLSA_USAR" : "BOLSA_CONTRATAR", ...(c.programs.rtw ? ["RETORNO_TRABAJO" as const] : [])];
    case "AWS12": return ["TALLER_DISENO_TRABAJO"];
    case "HOL8": return ["TALLER_LIDERAZGO"];
    case "RUMOR_KARIN": return ["LEY_KARIN_CLIMA", ...(c.programs.crisis ? ["CRISIS_DUELO" as const] : [])];
    case "PASTORAL": return ["BOLSA_PAE_PASTORAL"];
  }
}

/**
 * Sugerencias ordenadas: primero rojo, luego amarillo. En amarillo se sugiere
 * solo la charla preventiva (una vez), y solo si no hay ningún rojo en ese bloque.
 */
export function suggestActions(groups: ReportGroup[], c: SuggestionContext): Suggestion[] {
  const out: Suggestion[] = [];
  const blocks = new Set(groups.flatMap((g) => Object.keys(g.blocks) as IdokBlock[]));
  const yellow: { block: IdokBlock; groups: string[] }[] = [];
  for (const block of blocks) {
    const hit = (b: Band) => {
      const named = groups.filter((g) => g.label !== "Total" && g.blocks[block]?.band === b).map((g) => g.label);
      if (named.length > 0) return named;
      return groups.some((g) => g.label === "Total" && g.blocks[block]?.band === b) ? ["Total"] : [];
    };
    const red = hit("ROJO");
    if (red.length > 0) {
      for (const code of redActions(block, c)) out.push({ action: actionCatalog[code], blocks: [block], band: "ROJO", groups: red });
      continue;
    }
    const amber = hit("AMARILLO");
    if (amber.length > 0) yellow.push({ block, groups: amber });
  }
  if (yellow.length > 0) {
    out.push({
      action: actionCatalog.PSICOEDUCACION, blocks: yellow.map((y) => y.block), band: "AMARILLO",
      groups: [...new Set(yellow.flatMap((y) => y.groups))],
    });
  }
  return out;
}
