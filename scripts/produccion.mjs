#!/usr/bin/env node
/**
 * Herramientas para el paso a producción. Las corre el ingeniero en su
 * computador; nada de esto se ejecuta en Vercel ni pasa por el chat.
 *
 *   npm run prod:secretos
 *       Genera las claves de producción (sesiones, procesos, cifrado de la
 *       ficha y las tres claves de usuarios de la base). Se pegan en Vercel
 *       como variables "Sensitive" y en el script de usuarios de la base.
 *       No se guardan en ningún archivo.
 *
 *   MIGRATION_DATABASE_URL=... npm run prod:verificar
 *       Revisa la base de producción: migraciones al día, ningún usuario de
 *       la aplicación puede saltarse RLS, sin cuentas de demostración y con
 *       al menos una cuenta de administración general activa.
 *
 *   MIGRATION_DATABASE_URL=... npm run prod:primer-admin -- correo@dominio.cl "Nombre Apellido"
 *       Crea (o completa) la primera cuenta SUPER_ADMIN. Después, el resto
 *       del equipo se registra desde Administración → Equipo.
 */
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const [cmd, ...args] = process.argv.slice(2);

function secrets() {
  const b64 = (n) => randomBytes(n).toString("base64");
  const out = {
    JOBS_SECRET: randomBytes(32).toString("hex"),
    HASH_PEPPER_BASE64: b64(32),
    JWT_SIGNING_KEY_BASE64: b64(32),
    DATA_KEYS_JSON: JSON.stringify({ "1": b64(32) }),
    DATA_KEY_VERSION: "1",
    KMS_PROVIDER: "variables",
  };
  console.log("# Variables de producción. Péguelas en Vercel → Settings → Environment Variables,");
  console.log("# entorno Production, marcando \"Sensitive\". No las guarde en archivos ni las envíe por chat.\n");
  for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
  console.log("\n# Claves de los usuarios de la base (para scripts/bootstrap-db-users.sql y las URL de conexión):");
  for (const n of ["web_pw", "cron_pw", "qr_pw"]) console.log(`${n}=${randomBytes(24).toString("base64url")}`);
  console.log("\n# Guarde DATA_KEYS_JSON también en un gestor de contraseñas: sin esa llave la ficha cifrada no se puede leer.");
}

async function withDb(fn) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    console.error("Falta MIGRATION_DATABASE_URL (usuario dueño de la base de producción).");
    process.exit(1);
  }
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function verify() {
  const problems = [];
  const notes = [];
  await withDb(async (db) => {
    const dir = join(process.cwd(), "prisma", "migrations");
    const local = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    const applied = new Set((await db.query("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")).rows.map((r) => r.migration_name));
    const pending = local.filter((m) => !applied.has(m));
    if (pending.length) problems.push(`Migraciones sin aplicar (${pending.length}): ${pending.join(", ")}`);
    else notes.push(`Migraciones al día (${local.length}).`);

    // Miembros LOGIN de los grupos de la aplicación (sin contar al dueño, que en PostgreSQL 16+
    // queda como miembro administrativo de los roles que crea, sin heredar sus permisos).
    const members = `SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
                      WHERE g.rolname IN ('koinonos_app','koinonos_jobs','koinonos_survey') AND r.rolcanlogin
                        AND (r.rolbypassrls OR r.rolsuper)`;
    const bypass = (await db.query(`${members} AND (m.inherit_option OR m.set_option)`)
      .catch(() => db.query(`${members} AND r.rolname <> current_user`))).rows;
    if (bypass.length) problems.push(`Usuarios de la aplicación que pueden saltarse RLS: ${bypass.map((r) => r.rolname).join(", ")}`);
    else notes.push("Ningún usuario de la aplicación puede saltarse RLS.");

    const demo = (await db.query("SELECT count(*)::int n FROM platform.users WHERE email::text ILIKE '%@demo.koinonos.cl'")).rows[0].n;
    if (demo > 0) problems.push(`Hay ${demo} cuentas de demostración (@demo.koinonos.cl). La base de producción debe partir vacía.`);
    else notes.push("Sin cuentas de demostración.");

    const supers = (await db.query(
      `SELECT count(*)::int n FROM platform.user_roles r JOIN platform.users u ON u.id = r.user_id
        WHERE r.role = 'SUPER_ADMIN' AND r.revoked_at IS NULL AND u.is_active`)).rows[0].n;
    if (supers === 0) problems.push("No hay ninguna cuenta SUPER_ADMIN activa: use npm run prod:primer-admin.");
    else notes.push(`Cuentas SUPER_ADMIN activas: ${supers}.`);

    const flags = (await db.query("SELECT key FROM platform.system_feature_flags WHERE enabled ORDER BY key").catch(() => ({ rows: [] }))).rows;
    notes.push(flags.length ? `Funciones encendidas en la base: ${flags.map((f) => f.key).join(", ")}` : "Sin funciones encendidas en la base (se usan los valores por defecto).");
  });
  for (const n of notes) console.log(`  ok  ${n}`);
  for (const p of problems) console.log(`  !!  ${p}`);
  if (problems.length) process.exit(1);
  console.log("Base de producción lista.");
}

async function firstAdmin() {
  const [email, ...nameParts] = args;
  const name = nameParts.join(" ").trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || name.length < 3) {
    console.error('Uso: npm run prod:primer-admin -- correo@dominio.cl "Nombre Apellido"');
    process.exit(1);
  }
  await withDb(async (db) => {
    const found = await db.query("SELECT id FROM platform.users WHERE email = $1::citext", [email.toLowerCase()]);
    const id = found.rows[0]?.id ?? (await db.query(
      "INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email.toLowerCase(), name])).rows[0].id;
    await db.query(
      `INSERT INTO platform.user_roles (user_id, role) SELECT $1, 'SUPER_ADMIN'
        WHERE NOT EXISTS (SELECT 1 FROM platform.user_roles WHERE user_id = $1 AND role = 'SUPER_ADMIN' AND revoked_at IS NULL)`, [id]);
    console.log(`Cuenta SUPER_ADMIN lista para ${email.toLowerCase()}. Entra por "Equipo" con Google y configura Google Authenticator.`);
  });
}

if (cmd === "secretos") secrets();
else if (cmd === "verificar") await verify();
else if (cmd === "primer-admin") await firstAdmin();
else {
  console.error("Uso: node scripts/produccion.mjs secretos | verificar | primer-admin <correo> <nombre>");
  process.exit(1);
}
