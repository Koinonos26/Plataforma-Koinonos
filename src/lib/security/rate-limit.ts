/**
 * Límite de intentos por ventana fija.
 *
 * Implementación por defecto: PostgreSQL (platform.rate_limit_hit), un UPSERT
 * atómico que funciona igual con una o varias instancias de la app y no exige
 * infraestructura extra. Si el tráfico lo justifica, se puede cambiar por Redis
 * implementando RateLimiter.
 */
import { sha256Hex } from "./crypto";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
}

export interface RateLimiter {
  hit(bucket: string, windowSeconds: number, limit: number): Promise<RateLimitResult>;
}

/** Políticas con nombre: una sola fuente para las cifras. */
export const rateLimitPolicies = {
  /** Por cuenta (correo) y por IP, contra fuerza bruta. */
  login: { windowSeconds: 15 * 60, limit: Number(process.env.RATE_LIMIT_LOGIN_PER_15MIN ?? 5) },
  loginIp: { windowSeconds: 15 * 60, limit: 50 },
  mfa: { windowSeconds: 15 * 60, limit: 5 },
  register: { windowSeconds: 60 * 60, limit: 10 },
  triage: { windowSeconds: 60 * 60, limit: Number(process.env.RATE_LIMIT_TRIAGE_PER_HOUR ?? 10) },
  otpSend: { windowSeconds: 15 * 60, limit: 3 },
  otpVerify: { windowSeconds: 15 * 60, limit: 10 },
  refresh: { windowSeconds: 60, limit: 30 },
  webhook: { windowSeconds: 60, limit: Number(process.env.RATE_LIMIT_WEBHOOK_PER_MIN ?? 120) },
  arcop: { windowSeconds: 24 * 60 * 60, limit: 10 },
  // Reservas: evita que un script acapare horas (20 por hora por usuario).
  booking: { windowSeconds: 60 * 60, limit: 20 },
  // Encuesta IDOK-42 por QR: muchas personas comparten la red de una iglesia u
  // oficina, por eso el límite es amplio y se cuenta por red + campaña.
  idokSubmit: { windowSeconds: 10 * 60, limit: Number(process.env.RATE_LIMIT_IDOK_PER_10MIN ?? 120) },
  // Canje de códigos de bolsa: evita adivinar códigos.
  bagRedeem: { windowSeconds: 60 * 60, limit: 10 },
} as const;

export type RateLimitPolicy = keyof typeof rateLimitPolicies;

type RawQuery = <T>(sql: TemplateStringsArray, ...values: unknown[]) => Promise<T>;

export class PostgresRateLimiter implements RateLimiter {
  constructor(private readonly query: RawQuery) {}

  async hit(bucket: string, windowSeconds: number, limit: number): Promise<RateLimitResult> {
    const rows = await this.query<{ allowed: boolean; remaining: number; reset_at: Date }[]>`
      SELECT allowed, remaining, reset_at FROM platform.rate_limit_hit(${bucket}, ${windowSeconds}::int, ${limit}::int)`;
    const r = rows[0];
    if (!r) throw new Error("rate_limit_hit no devolvió filas");
    return { allowed: r.allowed, remaining: r.remaining, resetAt: new Date(r.reset_at) };
  }
}

/** Limitador en memoria: solo pruebas unitarias y desarrollo sin base. */
export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { start: number; hits: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  async hit(bucket: string, windowSeconds: number, limit: number): Promise<RateLimitResult> {
    const t = this.now();
    const b = this.buckets.get(bucket);
    const fresh = !b || b.start + windowSeconds * 1000 <= t;
    const next = fresh ? { start: t, hits: 1 } : { start: b.start, hits: b.hits + 1 };
    this.buckets.set(bucket, next);
    return {
      allowed: next.hits <= limit,
      remaining: Math.max(limit - next.hits, 0),
      resetAt: new Date(next.start + windowSeconds * 1000),
    };
  }
}

/**
 * Nombre del balde. El identificador (correo, IP) se guarda como hash para no
 * dejar datos personales en la tabla de límites.
 */
export function bucketKey(policy: RateLimitPolicy, identifier: string): string {
  return `${policy}:${sha256Hex(identifier.trim().toLowerCase())}`;
}

export async function checkRateLimit(
  limiter: RateLimiter,
  policy: RateLimitPolicy,
  identifier: string,
): Promise<RateLimitResult> {
  const p = rateLimitPolicies[policy];
  return limiter.hit(bucketKey(policy, identifier), p.windowSeconds, p.limit);
}

export class RateLimitedError extends Error {
  constructor(readonly resetAt: Date) {
    super("RATE_LIMITED");
  }
}

/** Lanza RateLimitedError si se superó el límite. */
export async function enforceRateLimit(
  limiter: RateLimiter,
  policy: RateLimitPolicy,
  identifier: string,
): Promise<RateLimitResult> {
  const r = await checkRateLimit(limiter, policy, identifier);
  if (!r.allowed) throw new RateLimitedError(r.resetAt);
  return r;
}
