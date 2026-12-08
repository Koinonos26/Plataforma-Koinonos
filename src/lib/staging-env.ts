/**
 * Completa las variables del ENTORNO DE PRUEBAS desde KOINONOS_STAGING_SECRET
 * y la conexión que deja la integración Supabase–Vercel (POSTGRES_URL).
 * Solo actúa con APP_ENV=staging y nunca reemplaza una variable ya definida.
 * Misma derivación que scripts/staging-secrets.mjs (verificado en pruebas).
 */
import { createHmac } from "node:crypto";

const derive = (secret: string, label: string) => createHmac("sha256", secret).update(`koinonos-staging:${label}`).digest();

export function stagingDbPassword(secret: string, role: string): string {
  return derive(secret, `db:${role}`).toString("base64url");
}

export function stagingDbUrl(url: string, role: string, password: string): string {
  const u = new URL(url);
  const user = decodeURIComponent(u.username);
  const dot = user.indexOf(".");
  u.username = dot > 0 ? `${role}${user.slice(dot)}` : role;
  u.password = password;
  if (!u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require");
  u.searchParams.set("uselibpqcompat", "true");
  return u.toString();
}

/** Valores derivados (sin tocar process.env). */
export function stagingValues(env: Record<string, string | undefined>): Record<string, string> {
  const secret = env.KOINONOS_STAGING_SECRET;
  if (env.APP_ENV !== "staging" || !secret || secret.length < 32) return {};
  const out: Record<string, string> = {
    JOBS_SECRET: derive(secret, "jobs").toString("hex"),
    HASH_PEPPER_BASE64: derive(secret, "pepper").toString("base64"),
    JWT_SIGNING_KEY_BASE64: derive(secret, "jwt").toString("base64"),
    DATA_KEYS_JSON: JSON.stringify({ "1": derive(secret, "data-key-1").toString("base64") }),
    DATA_KEY_VERSION: "1",
    PAYMENTS_FAKE: "1",
  };
  const pooled = env.POSTGRES_URL ?? env.POSTGRES_PRISMA_URL;
  if (pooled) {
    out.DATABASE_URL = stagingDbUrl(pooled, "koinonos_web", stagingDbPassword(secret, "koinonos_web"));
    out.JOBS_DATABASE_URL = stagingDbUrl(pooled, "koinonos_cron", stagingDbPassword(secret, "koinonos_cron"));
    out.SURVEY_DATABASE_URL = stagingDbUrl(pooled, "koinonos_qr", stagingDbPassword(secret, "koinonos_qr"));
  }
  const host = env.VERCEL_PROJECT_PRODUCTION_URL ?? env.VERCEL_URL;
  if (host) {
    out.APP_URL = `https://${host}`;
    out.WEBAUTHN_RP_ID = host;
  }
  return out;
}

let applied = false;
/** Idempotente: se llama al arrancar el servidor y desde proxy.ts. */
export function applyStagingEnv(): void {
  if (applied) return;
  applied = true;
  for (const [k, v] of Object.entries(stagingValues(process.env))) {
    if (!process.env[k]) process.env[k] = v;
  }
}
