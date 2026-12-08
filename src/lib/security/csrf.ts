/**
 * Protección CSRF para rutas que cambian estado.
 *
 * Dos capas independientes:
 *  1. Origen: el encabezado Origin (o, si falta, Referer) debe coincidir con APP_URL.
 *  2. Doble envío: la cookie k_csrf (no HttpOnly, SameSite=Strict) debe ser
 *     igual al encabezado x-csrf-token que agrega el cliente.
 * Las cookies de sesión ya son SameSite=Strict; esto cubre navegadores antiguos
 * y subdominios comprometidos.
 *
 * Los webhooks (Transbank, Khipu, DTE, WhatsApp) quedan fuera: se autentican
 * con firma HMAC (webhook.ts), no con cookies. Los procesos programados
 * (/api/jobs/) tampoco usan cookies: exigen el secreto JOBS_SECRET. Los retornos
 * de pasarelas (/api/pagos/) llegan desde Transbank o Bci Pagos y se
 * confirman contra la API de la pasarela, nunca con la sesión del navegador.
 */
import { randomBytes } from "node:crypto";
import { safeEqual } from "./crypto";

export const CSRF_COOKIE = "k_csrf";
export const CSRF_HEADER = "x-csrf-token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Prefijos exentos de CSRF (se autentican por firma). */
export const CSRF_EXEMPT_PREFIXES = ["/api/webhooks/", "/api/jobs/", "/api/pagos/"] as const;

export function newCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface CsrfInput {
  method: string;
  pathname: string;
  origin: string | null;
  referer: string | null;
  cookieToken: string | undefined;
  headerToken: string | null;
  allowedOrigins: readonly string[];
}

export type CsrfVerdict = { ok: true } | { ok: false; reason: "ORIGIN" | "TOKEN" };

export function checkCsrf(i: CsrfInput): CsrfVerdict {
  if (SAFE_METHODS.has(i.method.toUpperCase())) return { ok: true };
  if (CSRF_EXEMPT_PREFIXES.some((p) => i.pathname.startsWith(p))) return { ok: true };

  const source = i.origin ?? (i.referer ? safeOrigin(i.referer) : null);
  if (!source || !i.allowedOrigins.includes(source)) return { ok: false, reason: "ORIGIN" };

  if (!i.cookieToken || !i.headerToken || !safeEqual(i.cookieToken, i.headerToken)) {
    return { ok: false, reason: "TOKEN" };
  }
  return { ok: true };
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Orígenes permitidos: APP_URL y, en desarrollo, localhost. */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = new Set<string>();
  if (env.APP_URL) list.add(new URL(env.APP_URL).origin);
  // Entorno de pruebas en Vercel: también la dirección propia de cada publicación.
  if (env.APP_ENV === "staging") {
    for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
      if (host) list.add(`https://${host}`);
    }
  }
  if (env.NODE_ENV !== "production") {
    list.add("http://localhost:3000");
    list.add("http://127.0.0.1:3000");
  }
  return [...list];
}
