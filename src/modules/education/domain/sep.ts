/**
 * Carpeta mensual de verificación PME/SEP. La arma la base
 * (education.generate_sep_folder) con agregados y su SHA-256. Este módulo
 * tipa el contenido y verifica la huella al mostrarla.
 */
import { createHash } from "node:crypto";

export interface SepFolderContent {
  formato: "koinonos.sep.v1";
  mes: string;
  colegio: { nombre: string; rbd: string; segmento: string; matricula: number; financiamiento_sep: boolean };
  tamizajes: { anio: number; corte: number; cursos: number; respondentes: number }[];
  capacitaciones: { titulo: string; fecha: string; asistentes: number; facilitador: string | null; acta: string | null }[];
  protocolos: {
    protocolo: string; abiertos_en_el_mes: number;
    paso_24h_a_tiempo: number; paso_24h_atrasado: number;
    paso_48h_a_tiempo: number; paso_48h_atrasado: number;
    paso_10d_a_tiempo: number; paso_10d_atrasado: number;
    abiertos_al_cierre: number;
  }[];
  cico: { estudiantes_activos: string; registros_diarios: number; promedio_logro_pct: number | null };
  fast_track: { emitidos: number; canjeados: number };
  generado: string;
}

/**
 * PostgreSQL calcula el SHA-256 sobre jsonb::text, que ordena las claves por
 * largo y luego alfabéticamente, con ", " y ": " como separadores. Se
 * reproduce aquí para verificar la carpeta guardada.
 */
export function pgJsonText(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `[${v.map(pgJsonText).join(", ")}]`;
  if (typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort((a, b) => {
      const la = Buffer.byteLength(a), lb = Buffer.byteLength(b);
      return la !== lb ? la - lb : Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${pgJsonText((v as Record<string, unknown>)[k])}`).join(", ")}}`;
  }
  return JSON.stringify(v);
}

export function verifySepHash(content: unknown, sha256: string): boolean {
  return createHash("sha256").update(pgJsonText(content), "utf8").digest("hex") === sha256;
}

export const monthLabel = (ym: string) => {
  const [y = 1970, m = 1] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("es-CL", { month: "long", year: "numeric", timeZone: "UTC" });
};
