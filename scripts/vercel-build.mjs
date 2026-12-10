#!/usr/bin/env node
/**
 * Comando de compilación en Vercel ("node scripts/vercel-build.mjs").
 *
 * Con APP_ENV=staging y KOINONOS_STAGING_SECRET:
 *   1. aplica las migraciones con el usuario dueño (POSTGRES_URL_NON_POOLING,
 *      que deja la integración Supabase–Vercel, o MIGRATION_DATABASE_URL);
 *   2. crea o actualiza los usuarios koinonos_web, koinonos_cron y koinonos_qr
 *      con claves derivadas del secreto (nadie las copia a mano);
 *   3. si la base no tiene usuarios y SEED_DEMO_PASSWORD está definida, carga
 *      los datos de demostración.
 * Con APP_ENV=production solo verifica las variables (scripts/check-env.mjs
 * produccion) y se detiene si algo falta o sobra; las migraciones se corren
 * aparte, con respaldo previo y aprobación (docs/DESPLIEGUE.md §9).
 * Siempre: prisma generate y next build.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createHmac } from "node:crypto";
import pg from "pg";
import { DB_ROLES, dbPassword, minSecretOk } from "./staging-secrets.mjs";

const env = process.env;

/**
 * Procesos programados del entorno de pruebas con pg_cron + pg_net de Supabase
 * (el plan gratuito de Vercel solo permite tareas diarias). Horas en UTC:
 * equivalen a la hora de Chile en verano (UTC−3); en invierno corren una hora antes.
 */
const JOBS = [
  ["outbox", "* * * * *"], ["dte-dispatch", "*/5 * * * *"],
  ["reminders", "*/15 * * * *"], ["crisis-sla", "*/15 * * * *"], ["settlement-cycle", "*/15 * * * *"],
  ["rom", "0 * * * *"], ["late-cancel", "5 * * * *"], ["release-held", "10 * * * *"], ["craft-settle", "15 * * * *"],
  ["pat-charge", "20 * * * *"], ["protocols-overdue", "25 * * * *"],
  ["f29-draft", "0 10 * * *"], ["caf-alert", "0 11 * * *"], ["rx-expiry", "0 12 * * *"], ["inactivity", "0 13 * * *"],
  ["referrals-expire", "30 9 * * *"], ["agent-daily", "0 11 * * *"], ["sep-folders", "0 9 1 * *"],
];

async function scheduleJobs(db, secret) {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!host) { console.log("  (sin dominio de producción en Vercel: no se programan procesos)"); return; }
  try {
    await db.query("CREATE EXTENSION IF NOT EXISTS pg_cron");
    await db.query("CREATE EXTENSION IF NOT EXISTS pg_net");
  } catch (e) {
    console.log(`  (pg_cron o pg_net no disponibles: ${e.message}; programe los procesos a mano, ver docs/DESPLIEGUE.md)`);
    return;
  }
  const token = createHmac("sha256", secret).update("koinonos-staging:jobs").digest("hex");
  for (const [name, cron] of JOBS) {
    const sql = `SELECT net.http_post(url := 'https://${host}/api/jobs/${name}', ` +
      `headers := jsonb_build_object('Authorization', 'Bearer ${token}', 'Content-Type', 'application/json'), ` +
      `body := '{}'::jsonb, timeout_milliseconds := 60000)`;
    await db.query("SELECT cron.schedule($1, $2, $3)", [`koinonos-${name}`, cron, sql]);
  }
  console.log(`  ${JOBS.length} procesos programados en pg_cron`);
}
const run = (cmd, args, extra = {}) => execFileSync(cmd, args, { stdio: "inherit", env: { ...env, ...extra } });

function libpqCompat(url) {
  const u = new URL(url);
  // Supabase exige SSL; se respeta un sslmode explícito (p. ej. pruebas locales).
  if (!u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require");
  u.searchParams.set("uselibpqcompat", "true");
  return u.toString();
}

// Diagnóstico sin valores: qué variables relevantes llegaron a la compilación.
const relevant = Object.keys(env).filter((k) => /^(APP_ENV|KOINONOS_|SEED_|POSTGRES_|DATABASE_|MIGRATION_|SUPABASE_)/.test(k)).sort();
console.log(`› Entorno Vercel: ${env.VERCEL_ENV ?? "?"} · APP_ENV=${JSON.stringify(env.APP_ENV ?? null)}`);
console.log(`› Variables presentes (solo nombres): ${relevant.join(", ") || "(ninguna)"}`);

if (env.APP_ENV?.trim().toLowerCase() === "staging" && env.APP_ENV !== "staging") {
  throw new Error('APP_ENV debe ser exactamente "staging" (minúsculas, sin espacios).');
}
if (env.VERCEL_ENV === "production" && !env.APP_ENV) {
  throw new Error('Defina APP_ENV en Vercel: "staging" para pruebas o "production" para pacientes reales.');
}
if (env.APP_ENV === "production") {
  // Producción: no migra ni carga datos aquí (se hace a mano, con respaldo previo; ver docs/DESPLIEGUE.md §9).
  // La compilación se detiene si falta o sobra alguna variable (variables de pruebas, simuladores, demo).
  console.log("› Verificación de variables de producción");
  run("node", ["scripts/check-env.mjs", "produccion"]);
}
if (env.APP_ENV === "staging") {
  const secret = env.KOINONOS_STAGING_SECRET;
  const owner = env.MIGRATION_DATABASE_URL ?? env.POSTGRES_URL_NON_POOLING ?? env.DATABASE_URL_UNPOOLED ?? env.POSTGRES_URL;
  if (!minSecretOk(secret)) {
    const where = `entorno Vercel "${env.VERCEL_ENV ?? "?"}"`;
    throw new Error(secret
      ? `KOINONOS_STAGING_SECRET tiene ${secret.length} caracteres; necesita al menos 32 (${where}).`
      : `KOINONOS_STAGING_SECRET no está definida para el ${where}. Agréguela en Settings → Environment Variables marcando ese entorno y vuelva a desplegar.`);
  }
  if (!owner) throw new Error("Falta la conexión del dueño: conecte Supabase al proyecto o defina MIGRATION_DATABASE_URL.");
  const ownerUrl = libpqCompat(owner);

  // Una migración que falló y cuyo archivo ya no existe (se renombró o se quitó)
  // bloquearía todas las siguientes (Prisma P3009). Se marca como revertida,
  // igual que "prisma migrate resolve --rolled-back". Solo en pruebas.
  {
    const c = new pg.Client({ connectionString: ownerUrl });
    await c.connect();
    try {
      const t = (await c.query("SELECT to_regclass('_prisma_migrations') AS t")).rows[0].t;
      if (t) {
        const failed = (await c.query(
          "SELECT id, migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL")).rows;
        for (const f of failed.filter((r) => !existsSync(`prisma/migrations/${r.migration_name}/migration.sql`))) {
          console.log(`› Migración fallida sin archivo, se marca como revertida: ${f.migration_name}`);
          await c.query("UPDATE _prisma_migrations SET rolled_back_at = now() WHERE id = $1", [f.id]);
        }
      }
    } finally {
      await c.end();
    }
  }

  console.log("› Migraciones");
  run("npx", ["prisma", "migrate", "deploy"], { MIGRATION_DATABASE_URL: ownerUrl });

  console.log("› Usuarios de la base");
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    const groups = { [DB_ROLES.web]: "koinonos_app", [DB_ROLES.cron]: "koinonos_jobs", [DB_ROLES.qr]: "koinonos_survey" };
    for (const [role, group] of Object.entries(groups)) {
      const pw = dbPassword(secret, role).replace(/'/g, "''");
      const exists = (await db.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount > 0;
      await db.query(exists
        ? `ALTER ROLE ${role} LOGIN PASSWORD '${pw}'`
        : `CREATE ROLE ${role} LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${pw}'`);
      await db.query(`GRANT ${group} TO ${role}`);
    }
    const check = await db.query(
      "SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = ANY($1) AND (rolbypassrls OR rolsuper)", [Object.values(DB_ROLES)]);
    if (check.rowCount > 0) throw new Error("Un usuario de la aplicación puede saltarse RLS: se detiene la compilación.");
    const users = (await db.query("SELECT count(*)::int AS n FROM platform.users")).rows[0].n;
    // Con base vacía carga los datos demo; si ya existen, solo actualiza la clave
    // de los usuarios @demo.koinonos.cl (seed-demo.mjs se niega si hay usuarios reales).
    const demoUsers = (await db.query("SELECT count(*)::int AS n FROM platform.users WHERE email LIKE '%@demo.koinonos.cl'")).rows[0].n;
    console.log(`› Usuarios en la base: ${users} (demo: ${demoUsers}); SEED_DEMO_PASSWORD ${env.SEED_DEMO_PASSWORD ? `presente (${env.SEED_DEMO_PASSWORD.length} caracteres)` : "AUSENTE"}`);
    if ((users === 0 || demoUsers > 0) && env.SEED_DEMO_PASSWORD) {
      console.log("› Datos de demostración");
      run("node", ["scripts/seed-demo.mjs"], { SEED_DATABASE_URL: ownerUrl });
      console.log("› Casos de práctica");
      run("node", ["scripts/seed-demo-casos.mjs"], { SEED_DATABASE_URL: ownerUrl });
      console.log("› Instituciones de práctica (colegio y empresa)");
      run("node", ["scripts/seed-demo-instituciones.mjs"], { SEED_DATABASE_URL: ownerUrl });
    }
    // Solo pruebas: cuentas ADMIN para ingresar con Google (correos separados por coma).
    const googleAdmins = (env.GOOGLE_STAGING_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e));
    for (const email of googleAdmins) {
      const found = await db.query("SELECT id FROM platform.users WHERE email = $1::citext", [email]);
      const id = found.rows[0]?.id ?? (await db.query(
        "INSERT INTO platform.users (email, display_name, phone_e164, password_hash, updated_at) VALUES ($1, $2, '+56900000000', NULL, now()) RETURNING id",
        [email, "Administración (Google)"])).rows[0].id;
      await db.query("INSERT INTO platform.user_roles (user_id, role) SELECT $1, 'ADMIN' WHERE NOT EXISTS (SELECT 1 FROM platform.user_roles WHERE user_id = $1 AND role = 'ADMIN' AND revoked_at IS NULL)", [id]);
    }
    if (googleAdmins.length) console.log(`› Cuentas ADMIN para ingreso con Google: ${googleAdmins.length}`);
    await scheduleJobs(db, secret);
  } finally {
    await db.end();
  }
}

if (env.KOINONOS_SKIP_NEXT_BUILD === "1") process.exit(0); // solo para probar este script
console.log("› Compilación");
run("npx", ["prisma", "generate"], { MIGRATION_DATABASE_URL: env.MIGRATION_DATABASE_URL ?? "postgresql://x@localhost/x" });
run("npx", ["next", "build"]);
