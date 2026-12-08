import Link from "next/link";
import { cn } from "@/shared/lib/cn";
import { addDaysKey, santiagoKey, santiagoMinutes } from "@/shared/lib/week";

export type CalendarTone = "therapy" | "psychiatry" | "group" | "other";
export type CalendarState = "open" | "done" | "missed" | "cancelled";

export interface CalendarEvent {
  id: string;
  startsAt: Date;
  endsAt: Date;
  title: string;
  detail?: string;
  href?: string;
  tone: CalendarTone;
  state: CalendarState;
}

const toneClass: Record<CalendarTone, string> = {
  therapy: "bg-[#e1f0f1] text-[#0e5a5f]",
  psychiatry: "bg-[#e5ecf3] text-koinonos-primary",
  group: "bg-[#eeeaf7] text-[#4a3a7a]",
  other: "bg-[#eef1f3] text-[#3c4f5f]",
};
const stateClass: Record<CalendarState, string> = {
  open: "",
  done: "opacity-70",
  missed: "!bg-[#fdecea] !text-light-red",
  cancelled: "opacity-60 line-through decoration-1",
};
const stateText: Record<CalendarState, string> = { open: "", done: "realizada", missed: "inasistencia", cancelled: "cancelada" };

export const toneLegend: { tone: CalendarTone; label: string }[] = [
  { tone: "therapy", label: "Psicoterapia" },
  { tone: "psychiatry", label: "Psiquiatría y medicina" },
  { tone: "group", label: "Grupal (SMA)" },
];

const TZ = "America/Santiago";
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;
const time = (d: Date) => d.toLocaleTimeString("es-CL", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/**
 * Calendario semanal con grilla horaria (como Google Calendar) desde pantallas
 * medianas; en el celular se muestra como lista por día, que se lee mejor.
 * Se renderiza en el servidor: no necesita JavaScript.
 */
export function WeekCalendar({ weekStart, events, now, prevHref, nextHref, todayHref, emptyText, legend = true }: {
  /** Lunes de la semana, AAAA-MM-DD (hora de Chile). */
  weekStart: string;
  events: CalendarEvent[];
  now: Date;
  prevHref: string;
  nextHref: string;
  todayHref: string;
  emptyText: string;
  legend?: boolean;
}) {
  const all = Array.from({ length: 7 }, (_, i) => addDaysKey(weekStart, i));
  const byDay = new Map(all.map((k) => [k, [] as CalendarEvent[]]));
  for (const e of events) byDay.get(santiagoKey(e.startsAt))?.push(e);
  for (const list of byDay.values()) list.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const weekend = all.slice(5).some((k) => byDay.get(k)!.length > 0);
  const days = weekend ? all : all.slice(0, 5);

  const mins = events.flatMap((e) => [santiagoMinutes(e.startsAt), santiagoMinutes(e.endsAt) || 24 * 60]);
  const from = Math.min(8, ...mins.map((m) => Math.floor(m / 60)));
  const to = Math.max(20, ...mins.map((m) => Math.ceil(m / 60)));
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const todayKey = santiagoKey(now);
  const nowMin = santiagoMinutes(now);

  const first = new Date(`${weekStart}T12:00:00Z`);
  const last = new Date(`${days[days.length - 1]}T12:00:00Z`);
  const fmtMonth = (d: Date) => d.toLocaleDateString("es-CL", { timeZone: "UTC", month: "long" });
  const range = first.getUTCMonth() === last.getUTCMonth()
    ? `${first.getUTCDate()} al ${last.getUTCDate()} de ${fmtMonth(first)} ${first.getUTCFullYear()}`
    : `${first.getUTCDate()} de ${fmtMonth(first)} al ${last.getUTCDate()} de ${fmtMonth(last)} ${last.getUTCFullYear()}`;
  const dayName = (k: string, style: "short" | "long") => new Date(`${k}T12:00:00Z`).toLocaleDateString("es-CL", { timeZone: "UTC", weekday: style });
  const label = (e: CalendarEvent) => `${time(e.startsAt)} a ${time(e.endsAt)}, ${e.title}${e.detail ? `, ${e.detail}` : ""}${stateText[e.state] ? `, ${stateText[e.state]}` : ""}`;

  const EventBody = ({ e }: { e: CalendarEvent }) => (
    <>
      <span className="block font-bold">{e.title}</span>
      <span className="block tabular-nums">{time(e.startsAt)}–{time(e.endsAt)}</span>
      {e.detail && <span className="block truncate">{e.detail}</span>}
    </>
  );

  return (
    <section aria-label="Calendario semanal" className="k-card k-cal overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-koinonos-line px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <Link className="k-btn k-btn-ghost min-h-10 px-4 text-sm" href={todayHref as "/"}>Hoy</Link>
          <Link className="k-btn k-btn-ghost size-10 min-h-10 p-0 text-lg" href={prevHref as "/"} aria-label="Semana anterior">‹</Link>
          <Link className="k-btn k-btn-ghost size-10 min-h-10 p-0 text-lg" href={nextHref as "/"} aria-label="Semana siguiente">›</Link>
        </div>
        <p className="font-display text-xl font-semibold first-letter:uppercase" aria-live="polite">{range}</p>
      </div>

      {/* Celular: lista por día */}
      <ol className="divide-y divide-koinonos-line md:hidden">
        {days.map((k) => {
          const list = byDay.get(k)!;
          const isToday = k === todayKey;
          return (
            <li key={k} className="flex gap-4 px-4 py-3">
              <div className="w-12 shrink-0 text-center">
                <span className="block text-xs font-semibold capitalize text-koinonos-ink-soft">{dayName(k, "short")}</span>
                <span className={cn("mx-auto mt-0.5 grid size-9 place-items-center rounded-full text-lg font-bold", isToday && "bg-koinonos-secondary text-white")}>{Number(k.slice(8))}</span>
              </div>
              <div className="min-w-0 flex-1 space-y-2 pt-1">
                {list.length === 0 ? <p className="pt-2 text-sm text-koinonos-ink-soft">Sin horas</p> : list.map((e) => {
                  const cls = cn("block rounded-lg border-l-4 border-current px-3 py-2 text-sm", toneClass[e.tone], stateClass[e.state]);
                  return e.href
                    ? <Link key={e.id} href={e.href as "/"} className={cls} aria-label={label(e)}><EventBody e={e} /></Link>
                    : <div key={e.id} className={cls} aria-label={label(e)}><EventBody e={e} /></div>;
                })}
              </div>
            </li>
          );
        })}
      </ol>

      {/* Pantallas medianas y grandes: grilla horaria */}
      <div className="hidden md:block">
        <div className="grid border-b border-koinonos-line" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` }}>
          <div />
          {days.map((k) => {
            const isToday = k === todayKey;
            return (
              <div key={k} className="border-l border-koinonos-line py-2 text-center">
                <span className={cn("block text-xs font-semibold capitalize", isToday ? "text-koinonos-secondary" : "text-koinonos-ink-soft")}>{dayName(k, "short")}</span>
                <span className={cn("mx-auto mt-0.5 grid size-10 place-items-center rounded-full font-display text-xl font-semibold", isToday && "bg-koinonos-secondary text-white")}>{Number(k.slice(8))}</span>
              </div>
            );
          })}
        </div>
        <div className="grid" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` }}>
          <div aria-hidden className="relative">
            {hours.map((h) => (
              <div key={h} className="relative h-[var(--k-hour)]">
                <span className="absolute -top-2 right-2 text-[0.6875rem] font-medium tabular-nums text-koinonos-ink-soft">{h === from ? "" : hourLabel(h)}</span>
              </div>
            ))}
          </div>
          {days.map((k) => {
            const list = byDay.get(k)!;
            const isToday = k === todayKey;
            return (
              <ol key={k} aria-label={dayName(k, "long")} className={cn("relative border-l border-koinonos-line", isToday && "bg-koinonos-tint-secondary/35")}>
                {hours.map((h) => <li key={h} aria-hidden className="h-[var(--k-hour)] border-b border-koinonos-line/70 last:border-b-0" />)}
                {list.map((e) => {
                  const top = ((santiagoMinutes(e.startsAt) - from * 60) / 60);
                  const len = Math.max(0.5, (e.endsAt.getTime() - e.startsAt.getTime()) / 3_600_000);
                  const style = { top: `calc(${top} * var(--k-hour))`, height: `calc(${len} * var(--k-hour) - 2px)` };
                  const cls = cn("k-cal-event", toneClass[e.tone], stateClass[e.state]);
                  return (
                    <li key={e.id}>
                      {e.href
                        ? <Link href={e.href as "/"} className={cls} style={style} aria-label={label(e)} title={label(e)}><EventBody e={e} /></Link>
                        : <div className={cls} style={style} aria-label={label(e)} title={label(e)}><EventBody e={e} /></div>}
                    </li>
                  );
                })}
                {isToday && nowMin >= from * 60 && nowMin <= to * 60 && (
                  <li aria-hidden className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-light-red" style={{ top: `calc(${(nowMin - from * 60) / 60} * var(--k-hour))` }}>
                    <span className="absolute -left-1.5 -top-[5px] size-3 rounded-full bg-light-red" />
                  </li>
                )}
              </ol>
            );
          })}
        </div>
      </div>

      {(legend || events.length === 0) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-koinonos-line px-4 py-3 text-sm sm:px-5">
          {events.length === 0 && <p className="mr-auto text-koinonos-ink-soft">{emptyText}</p>}
          {legend && toneLegend.map((l) => (
            <span key={l.tone} className="inline-flex items-center gap-2">
              <span aria-hidden className={cn("size-3 rounded-sm border-l-4 border-current", toneClass[l.tone])} />{l.label}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
