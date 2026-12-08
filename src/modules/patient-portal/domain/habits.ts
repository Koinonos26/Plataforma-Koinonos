/**
 * Bitácora de Hábitos MEV (protocolo SMILES y sueño): check-in diario de 15 s.
 * Se sincroniza con la ficha del médico MEV (misma tabla habit_logs, RLS
 * por relación de cuidado).
 */
import { z } from "zod";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fecha local de Chile (America/Santiago) en formato AAAA-MM-DD. */
export function todayInChile(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(now);
}

export const HabitCheckIn = z
  .object({
    logDate: z.iso.date(),
    sleepHours: z.number().min(0).max(24).multipleOf(0.5).nullable(),
    morningSunlight: z.boolean().nullable(),
    screensCutoff: z.boolean().nullable(),
    vegetableServings: z.number().int().min(0).max(20).nullable(),
    legumeServings: z.number().int().min(0).max(10).nullable(),
    movementMinutes: z.number().int().min(0).max(600).nullable(),
  })
  .refine((v) => Object.entries(v).some(([k, x]) => k !== "logDate" && x !== null), {
    message: "Registre al menos un hábito",
  });
export type HabitCheckIn = z.infer<typeof HabitCheckIn>;

/** Se aceptan registros de hoy y de los 7 días anteriores (no futuros). */
export function checkInDateAllowed(logDate: string, now = new Date()): boolean {
  const today = todayInChile(now);
  if (logDate > today) return false;
  const diff = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${logDate}T00:00:00Z`)) / DAY_MS;
  return diff <= 7;
}

export interface HabitDay {
  logDate: string;
  sleepHours: number | null;
  morningSunlight: boolean | null;
  screensCutoff: boolean | null;
  vegetableServings: number | null;
  legumeServings: number | null;
  movementMinutes: number | null;
}

export interface HabitSummary {
  days: number;
  avgSleepHours: number | null;
  sunlightDays: number;
  screensCutoffDays: number;
  avgVegetableServings: number | null;
  avgLegumeServings: number | null;
  totalMovementMinutes: number;
  /** Días seguidos con registro, terminando hoy o ayer. */
  streak: number;
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

export function summarizeHabits(days: HabitDay[], now = new Date()): HabitSummary {
  const nums = <K extends keyof HabitDay>(k: K) => days.map((d) => d[k]).filter((v): v is NonNullable<HabitDay[K]> => v !== null);
  const dates = new Set(days.map((d) => d.logDate));
  let streak = 0;
  const cursor = new Date(`${todayInChile(now)}T12:00:00Z`);
  if (!dates.has(cursor.toISOString().slice(0, 10))) cursor.setUTCDate(cursor.getUTCDate() - 1);
  while (dates.has(cursor.toISOString().slice(0, 10))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return {
    days: days.length,
    avgSleepHours: avg(nums("sleepHours") as number[]),
    sunlightDays: days.filter((d) => d.morningSunlight === true).length,
    screensCutoffDays: days.filter((d) => d.screensCutoff === true).length,
    avgVegetableServings: avg(nums("vegetableServings") as number[]),
    avgLegumeServings: avg(nums("legumeServings") as number[]),
    totalMovementMinutes: (nums("movementMinutes") as number[]).reduce((a, b) => a + b, 0),
    streak,
  };
}
