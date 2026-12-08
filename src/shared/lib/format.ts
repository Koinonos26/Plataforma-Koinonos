/** Formatos de fecha y dinero en hora y convención de Chile. */
const TZ = "America/Santiago";

export const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("es-CL", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }) : "—";

export const fmtTime = (d: Date | string) =>
  new Date(d).toLocaleTimeString("es-CL", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const fmtDateTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("es-CL", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—";

export const fmtDay = (d: Date | string) =>
  new Date(d).toLocaleDateString("es-CL", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });

export const clp = (v: number) => `$${Math.round(v).toLocaleString("es-CL")}`;

/** Clave de día (AAAA-MM-DD) en hora de Chile, para agrupar. */
export const dayKey = (d: Date | string) => new Date(d).toLocaleDateString("sv-SE", { timeZone: TZ });
