import type { CaminoSeries } from "../domain/rom";

const palette = { PHQ9: "#0c3352", GAD7: "#1c8288", BAT12: "#c0571b" } as const;
const dash = { PHQ9: "", GAD7: "6 4", BAT12: "2 4" } as const;
const SESSIONS = [1, 5, 9];

/**
 * "Mi Camino de Bienestar": evolución de cada cuestionario respecto de su
 * rango (0 % = sin síntomas). Línea base vs. sesión 5 vs. sesión 9.
 * Accesible: la tabla con los mismos datos va justo debajo.
 */
export function MiCaminoChart({ series, emptyText }: { series: CaminoSeries[]; emptyText?: string }) {
  const W = 560, H = 220, L = 52, R = 40, T = 16, B = 36;
  const x = (s: number) => L + ((SESSIONS.indexOf(s) >= 0 ? SESSIONS.indexOf(s) : (s - 1) / 4) / 2) * (W - L - R);
  const y = (pct: number) => T + (pct / 100) * (H - T - B);
  const pct = (v: number, [lo, hi]: [number, number]) => ((v - lo) / (hi - lo)) * 100;
  const withData = series.filter((s) => s.points.length > 0);

  if (withData.length === 0) {
    return <p>{emptyText ?? "Aún no hay mediciones. Tu primer cuestionario llegará 24 horas antes de tu primera sesión."}</p>;
  }
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-3xl" role="img" aria-labelledby="camino-title camino-desc">
        <title id="camino-title">Evolución de tus cuestionarios</title>
        <desc id="camino-desc">Mientras más baja la línea, menos malestar. Los datos están en la tabla siguiente.</desc>
        {[0, 50, 100].map((p) => (
          <g key={p}>
            <line x1={L} x2={W - R} y1={y(100 - p)} y2={y(100 - p)} stroke="#d0dce5" />
            <text x={L - 8} y={y(100 - p) + 4} textAnchor="end" fontSize="11" fill="#0c3352">{p === 0 ? "Menos" : p === 100 ? "Más" : ""}</text>
          </g>
        ))}
        {SESSIONS.map((s) => (
          <text key={s} x={x(s)} y={H - 12} textAnchor="middle" fontSize="12" fill="#0c3352">{s === 1 ? "Inicio" : `Sesión ${s}`}</text>
        ))}
        {withData.map((s) => {
          const pts = s.points.map((p) => [x(p.session), y(100 - pct(p.total, s.range))] as const);
          return (
            <g key={s.instrument}>
              <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={palette[s.instrument]} strokeWidth="3" strokeDasharray={dash[s.instrument]} />
              {pts.map(([cx, cy], i) => <circle key={i} cx={cx} cy={cy} r="5" fill={palette[s.instrument]} />)}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-4 text-sm">
        {withData.map((s) => (
          <span key={s.instrument} className="inline-flex items-center gap-2">
            <svg width="28" height="8" aria-hidden><line x1="0" x2="28" y1="4" y2="4" stroke={palette[s.instrument]} strokeWidth="3" strokeDasharray={dash[s.instrument]} /></svg>
            {s.label}
          </span>
        ))}
      </figcaption>
      <table className="mt-4 w-full text-left text-sm">
        <caption className="sr-only">Puntajes por medición</caption>
        <thead><tr><th scope="col">Cuestionario</th>{SESSIONS.map((s) => <th key={s} scope="col">{s === 1 ? "Inicio" : `Sesión ${s}`}</th>)}<th scope="col">Cambio</th></tr></thead>
        <tbody>
          {withData.map((s) => (
            <tr key={s.instrument} className="border-t border-koinonos-border">
              <th scope="row" className="py-1 font-normal">{s.label}</th>
              {SESSIONS.map((n) => <td key={n}>{s.points.find((p) => p.session === n)?.total ?? "—"}</td>)}
              <td>{s.change === null ? "—" : s.change > 0 ? `+${s.change}` : s.change}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
