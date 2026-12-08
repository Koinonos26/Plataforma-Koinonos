/** Utilidades de semana y hora en Chile (America/Santiago), con horario de verano incluido. */
const TZ = "America/Santiago";

/** Desfase de Santiago respecto de UTC en minutos (p. ej. -180 en verano). */
export function tzOffsetMinutes(at: Date): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Medianoche de Santiago del día AAAA-MM-DD, como instante UTC. */
export function santiagoMidnight(key: string): Date {
  const guess = new Date(`${key}T00:00:00Z`);
  const off = tzOffsetMinutes(new Date(guess.getTime() + 12 * 3_600_000));
  return new Date(guess.getTime() - off * 60_000);
}

/** Clave AAAA-MM-DD del día en Santiago. */
export const santiagoKey = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: TZ });

/** Minutos desde la medianoche de Santiago. */
export function santiagoMinutes(d: Date): number {
  const [h, m] = d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":").map(Number);
  return h! * 60 + m!;
}

/** Suma días a una clave AAAA-MM-DD. */
export function addDaysKey(key: string, n: number): string {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Lunes de la semana que contiene la clave dada. */
export function mondayKey(key: string): string {
  const dow = new Date(`${key}T12:00:00Z`).getUTCDay(); // 0 = domingo
  return addDaysKey(key, dow === 0 ? -6 : 1 - dow);
}

/** Valida una clave AAAA-MM-DD que viene de la URL. */
export const isDayKey = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
