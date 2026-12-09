/**
 * Arnés de pruebas de base de datos.
 *
 * Crea una base nueva, aplica las migraciones reales de prisma/migrations
 * y entrega clientes conectados con los roles que usará producción:
 *   - admin  : superusuario/dueño (solo para preparar datos)
 *   - app    : usuario LOGIN miembro de koinonos_app (sujeto a RLS)
 *   - jobs   : usuario LOGIN miembro de koinonos_jobs (puede usar SYSTEM)
 *   - survey : usuario LOGIN miembro de koinonos_survey (endpoint QR IDOK-42)
 *
 * Variable requerida: TEST_DATABASE_ADMIN_URL (superusuario), por ejemplo
 *   postgresql://postgres@localhost:5432/postgres
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

export const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const DB_NAME = `koinonos_test_${process.pid}`;

function withDb(url: string, db: string, user?: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  return u.toString();
}

export interface Harness {
  admin: pg.Client;
  /** URL del usuario de aplicación (miembro de koinonos_app) para Prisma. */
  appUrl: string;
  /** URL del usuario de procesos programados (miembro de koinonos_jobs). */
  jobsUrl: string;
  connect(kind: "app" | "jobs" | "survey"): Promise<pg.Client>;
  teardown(): Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  if (!ADMIN_URL) throw new Error("TEST_DATABASE_ADMIN_URL no definida");
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await root.query(`CREATE DATABASE ${DB_NAME}`);

  const admin = new pg.Client({ connectionString: withDb(ADMIN_URL, DB_NAME) });
  await admin.connect();
  const migDir = join(process.cwd(), "prisma", "migrations");
  for (const dir of readdirSync(migDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    await admin.query(readFileSync(join(migDir, dir, "migration.sql"), "utf8"));
  }
  // Usuarios LOGIN de prueba (los roles de grupo los crea la migración).
  await admin.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='koinonos_web_test') THEN
        CREATE ROLE koinonos_web_test LOGIN IN ROLE koinonos_app; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='koinonos_cron_test') THEN
        CREATE ROLE koinonos_cron_test LOGIN IN ROLE koinonos_jobs; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='koinonos_qr_test') THEN
        CREATE ROLE koinonos_qr_test LOGIN IN ROLE koinonos_survey; END IF;
    END $$;`);

  const opened: pg.Client[] = [];
  const users = { app: "koinonos_web_test", jobs: "koinonos_cron_test", survey: "koinonos_qr_test" } as const;

  return {
    admin,
    appUrl: withDb(ADMIN_URL, DB_NAME, users.app),
    jobsUrl: withDb(ADMIN_URL, DB_NAME, users.jobs),
    async connect(kind) {
      const c = new pg.Client({ connectionString: withDb(ADMIN_URL!, DB_NAME, users[kind]) });
      await c.connect();
      opened.push(c);
      return c;
    },
    async teardown() {
      for (const c of opened) await c.end().catch(() => undefined);
      await admin.end();
      await root.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
      await root.end();
    },
  };
}

/** Ejecuta `fn` dentro de una transacción con el contexto RLS indicado. */
export async function asUser<T>(
  c: pg.Client,
  ctx: { userId?: string; role: string; orgId?: string },
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  await c.query("BEGIN");
  try {
    await c.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.role', $2, true), set_config('app.org_id', $3, true)",
      [ctx.userId ?? "", ctx.role, ctx.orgId ?? ""],
    );
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  }
}
