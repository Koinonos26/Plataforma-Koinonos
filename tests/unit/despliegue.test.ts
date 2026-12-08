import { describe, expect, it } from "vitest";
import { appEnv, isRealProduction } from "@/lib/env";

describe("entorno del despliegue", () => {
  it("sin APP_ENV, NODE_ENV=production cuenta como producción real (falla cerrada)", () => {
    expect(appEnv({ NODE_ENV: "production" })).toBe("production");
    expect(isRealProduction({ NODE_ENV: "production" })).toBe(true);
    expect(appEnv({ NODE_ENV: "development" })).toBe("development");
  });
  it("el entorno de pruebas permite simuladores aunque NODE_ENV sea production", () => {
    expect(isRealProduction({ NODE_ENV: "production", APP_ENV: "staging" })).toBe(false);
  });
  it("un valor desconocido no abre los simuladores", () => {
    expect(isRealProduction({ NODE_ENV: "production", APP_ENV: "prueba" })).toBe(true);
  });
});

describe("secretos derivados del entorno de pruebas", async () => {
  const { stagingValues, stagingDbPassword, stagingDbUrl } = await import("@/lib/staging-env");
  // @ts-expect-error módulo .mjs sin tipos
  const script = await import("../../scripts/staging-secrets.mjs");
  const secret = "s".repeat(40);
  const base = { APP_ENV: "staging", KOINONOS_STAGING_SECRET: secret };

  it("la aplicación y el script de build derivan las mismas claves de base de datos", () => {
    for (const role of ["koinonos_web", "koinonos_cron", "koinonos_qr"]) {
      expect(stagingDbPassword(secret, role)).toBe(script.dbPassword(secret, role));
    }
    const url = "postgresql://postgres.abc123:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres";
    expect(stagingDbUrl(url, "koinonos_web", "p")).toBe(script.withDbUser(url, "koinonos_web", "p"));
  });

  it("el token de tareas coincide con el que usa pg_cron", async () => {
    const { createHmac } = await import("node:crypto");
    const v = stagingValues(base);
    expect(v.JOBS_SECRET).toBe(createHmac("sha256", secret).update("koinonos-staging:jobs").digest("hex"));
  });

  it("no actúa fuera de staging ni con un secreto corto", () => {
    expect(stagingValues({ ...base, APP_ENV: "production" })).toEqual({});
    expect(stagingValues({ APP_ENV: "staging", KOINONOS_STAGING_SECRET: "corto" })).toEqual({});
  });

  it("conserva el sufijo del pooler y fuerza SSL", () => {
    const v = stagingValues({ ...base, POSTGRES_URL: "postgresql://postgres.abc123:x@h.pooler.supabase.com:6543/postgres", VERCEL_PROJECT_PRODUCTION_URL: "koinonos.vercel.app" });
    const u = new URL(v.DATABASE_URL ?? "");
    expect(u.username).toBe("koinonos_web.abc123");
    expect(u.searchParams.get("sslmode")).toBe("require");
    expect(new URL(v.JOBS_DATABASE_URL ?? "").username).toBe("koinonos_cron.abc123");
    expect(v.APP_URL).toBe("https://koinonos.vercel.app");
    expect(v.PAYMENTS_FAKE).toBe("1");
    expect(JSON.parse(v.DATA_KEYS_JSON ?? "{}")["1"]).toHaveLength(44);
  });

  it("una conexión directa usa el nombre de rol sin sufijo", () => {
    expect(new URL(script.withDbUser("postgresql://postgres:x@db.abc.supabase.co:5432/postgres", "koinonos_qr", "p")).username).toBe("koinonos_qr");
  });
});
