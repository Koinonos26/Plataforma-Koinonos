#!/usr/bin/env node
/**
 * Datos de demostración para revisar las pantallas de Fase 5 (pagos,
 * Tributario, Panel ejecutivo y Auditoría) en un entorno local o de prueba.
 *
 *   SEED_DATABASE_URL=postgresql://dueño@host/base node scripts/seed-demo.mjs
 *
 * - Se niega a correr con NODE_ENV=production o si la base tiene usuarios que
 *   no son de demostración (correo @demo.koinonos.cl).
 * - Es idempotente: si ya existen los usuarios demo, no hace nada.
 * - Los datos personales son ficticios y los campos cifrados quedan con un
 *   valor de relleno: la ficha clínica de estos pacientes no se puede abrir.
 * - No crea CAF: la pantalla Tributario muestra "Sin CAF" y las boletas quedan
 *   en cola hasta que Finanzas suba los CAF reales del SII.
 *
 * Contraseña de todos los usuarios demo: la de SEED_DEMO_PASSWORD (mínimo 12
 * caracteres). Los roles que no son paciente crean su segundo factor al entrar.
 */
import { randomBytes, randomUUID, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const scrypt = promisify(scryptCb);
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64; // iguales a src/lib/security/password.ts

async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(pw.normalize("NFKC"), salt, KEYLEN, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

const url = process.env.SEED_DATABASE_URL;
const password = process.env.SEED_DEMO_PASSWORD ?? "";
if (process.env.APP_ENV === "production" || (process.env.NODE_ENV === "production" && process.env.APP_ENV !== "staging")) throw new Error("seed-demo no corre en producción.");
if (!url) throw new Error("Falta SEED_DATABASE_URL (usuario dueño de la base, no el de la aplicación).");
if (password.length < 12) throw new Error("SEED_DEMO_PASSWORD debe tener al menos 12 caracteres.");

const DOMAIN = "demo.koinonos.cl";
const db = new pg.Client({ connectionString: url });
await db.connect();
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

try {
  const { demo } = await one(`SELECT count(*)::int AS demo FROM platform.users WHERE email LIKE $1`, [`%@${DOMAIN}`]);
  if (demo > 0) {
    // Los datos ya existen: solo se alinea la clave de los usuarios demo con
    // SEED_DEMO_PASSWORD, por si la variable cambió después del primer seed.
    const r = await db.query(`UPDATE platform.users SET password_hash = $1, updated_at = now() WHERE email LIKE $2`,
      [await hashPassword(password), `%@${DOMAIN}`]);
    console.log(`Los datos de demostración ya existen. Clave actualizada en ${r.rowCount} usuarios demo.`);
    process.exit(0);
  }

  const { real } = await one(`SELECT count(*)::int AS real FROM platform.users WHERE email NOT LIKE $1`, [`%@${DOMAIN}`]);
  if (real > 0) throw new Error("La base tiene usuarios reales: el seed de demostración solo corre en una base vacía o de prueba.");
  await db.query("BEGIN");
  const hash = await hashPassword(password);
  async function user(local, name, role) {
    const u = await one(
      `INSERT INTO platform.users (email, display_name, phone_e164, password_hash, updated_at) VALUES ($1, $2, '+56900000000', $3, now()) RETURNING id`,
      [`${local}@${DOMAIN}`, name, hash]);
    await db.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)`, [u.id, role]);
    return u.id;
  }

  // Equipo interno
  await user("admin", "Administración Koinonos", "ADMIN");
  await user("finanzas", "Finanzas Koinonos", "FINANCE");
  await user("auditoria", "Auditoría externa", "AUDITOR");

  // Profesionales
  const pros = [];
  for (const [local, name, role, profession] of [
    ["psicologa1", "Psicóloga Demo 1", "PSYCHOLOGIST", "PSICOLOGIA"],
    ["psicologo2", "Psicólogo Demo 2", "PSYCHOLOGIST", "PSICOLOGIA"],
    ["psiquiatra-ij", "Psiquiatra IJ Demo", "PSYCHIATRIST_IJ", "PSIQUIATRIA_IJ"],
  ]) {
    const uid = await user(local, name, role);
    const p = await one(
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties)
       VALUES ($1, $2, now(), $3, '{}') RETURNING id`, [uid, `DEMO-${randomUUID().slice(0, 8)}`, profession]);
    pros.push({ id: p.id, profession });
  }

  // Pacientes con consentimiento firmado
  const tpl = await one(`SELECT id FROM clinical_core.consent_templates WHERE version LIKE 'adulto%' ORDER BY version DESC LIMIT 1`);
  const patients = [];
  for (let i = 1; i <= 6; i++) {
    const uid = await user(`paciente${i}`, `Paciente Demo ${i}`, "PATIENT");
    const p = await one(
      `INSERT INTO clinical_core.patients (user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ($1, '\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', $2, $3, now()) RETURNING id`,
      [uid, `19${80 + i}-0${i}-1${i}`, i % 2 ? "FONASA" : "ISAPRE"]);
    if (tpl) {
      const c = await one(
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash) VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p.id, tpl.id]);
      await db.query(`UPDATE clinical_core.consents SET status = 'SIGNED', otp_hash = repeat('f', 64), signer_ip = '127.0.0.1' WHERE id = $1`, [c.id]);
    }
    patients.push({ id: p.id, userId: uid });
  }

  // Agenda del mes: bloques de 4 horas en días hábiles pasados y futuros.
  const blocks = await db.query(
    `SELECT d AS day FROM generate_series(date_trunc('month', now() AT TIME ZONE 'America/Santiago'),
                                         date_trunc('month', now() AT TIME ZONE 'America/Santiago') + interval '1 month' - interval '1 day', interval '1 day') d
      WHERE extract(isodow FROM d) < 6`);
  for (const pr of pros) {
    for (const { day } of blocks.rows) {
      await db.query(
        `INSERT INTO clinical_core.availability_blocks (practitioner_id, starts_at, ends_at, modality)
         VALUES ($1, ($2::timestamp + interval '9 hours') AT TIME ZONE 'America/Santiago', ($2::timestamp + interval '13 hours') AT TIME ZONE 'America/Santiago', 'ONLINE')`,
        [pr.id, day]);
    }
  }

  // Planes y pagos
  async function plan(patient, code, installments, gateway, paidCount, opts = {}) {
    const net = installments.reduce((a, b) => a + b, 0);
    const cp = await one(
      `INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, funding_source, list_price_clp, net_price_clp, installments, sessions_total, started_at, ends_at, validity_days)
       VALUES ($1, $2, 'ACTIVE', 'PRIVATE', $3, $3, $4, '{}'::jsonb, now() - interval '20 days', now() + interval '70 days', 90) RETURNING id`,
      [patient.id, code, net, installments.length]);
    for (let i = 0; i < installments.length; i++) {
      const paid = i < paidCount;
      const failed = !paid && opts.failSecond && i === 1;
      const pay = await one(
        `INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, payer_user_id, care_plan_id, patient_id, installment_no, due_on, paid_at, buy_order, failure_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::smallint, current_date + 30 * ($8::int - 1) - 20, $9, $10, $11) RETURNING id`,
        [`demo:${cp.id}:${i + 1}`, gateway, paid ? "PAID" : failed ? "FAILED" : "PENDING", installments[i], patient.userId, cp.id, patient.id, i + 1,
          paid ? new Date(Date.now() - (i + 1) * 3600_000) : null, `KDEMO${randomBytes(6).toString("hex")}`, failed ? "TBK_-1" : null]);
      if (paid) {
        await db.query(
          `INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, iva_clp, total_clp, description, payment_id)
           VALUES ($1, 'SPA', 41, 'QUEUED', 0, $2, 0, $2, $3, $4)`, [`demo:b41:${pay.id}`, installments[i], `Plan ${code} · cuota ${i + 1} de ${installments.length}`, pay.id]);
      }
      if (failed) {
        await db.query(
          `INSERT INTO billing.payment_attempts (payment_id, attempt_no, scheduled_for, executed_at, response_code)
           VALUES ($1, 1, now() - interval '2 days', now() - interval '2 days', 'TBK_-1'), ($1, 2, now() + interval '1 day', NULL, NULL), ($1, 3, now() + interval '5 days', NULL, NULL)`, [pay.id]);
      }
    }
    patient.planId = cp.id;
    return cp.id;
  }
  await plan(patients[0], "S1", [60_000, 60_000, 60_000], "ONECLICK", 1);
  await plan(patients[1], "S2", [80_000, 80_000, 80_000], "ONECLICK", 1, { failSecond: true });
  await plan(patients[2], "D1", [35_000], "WEBPAY_PLUS", 1);
  await plan(patients[3], "D2", [45_000], "BCI_PAGOS", 1);
  await plan(patients[4], "D1", [35_000], "KHIPU", 1);
  for (const p of patients.slice(0, 2)) {
    await db.query(
      `INSERT INTO billing.card_inscriptions (user_id, username, status, tbk_user_enc, card_type, card_last4, activated_at)
       VALUES ($1, $2, 'ACTIVE', '\\x00', 'Visa', '6623', now() - interval '20 days')`, [p.userId, `k-${p.userId}`]);
  }

  // Sesiones del mes (pasadas realizadas o no-show; futuras agendadas) y NPS.
  const kinds = { PSICOLOGIA: "PSYCHOTHERAPY", PSIQUIATRIA_IJ: "PSYCHIATRY_IJ" };
  let slot = 0;
  for (const { day } of blocks.rows) {
    for (const pr of pros) {
      const patient = patients[slot % patients.length];
      slot++;
      const starts = new Date(new Date(day).getTime() + (10 + (slot % 3)) * 3600_000 + 3 * 3600_000);
      const past = starts.getTime() < Date.now();
      const status = past ? (slot % 7 === 0 ? "NO_SHOW" : "COMPLETED") : "SCHEDULED";
      const a = await one(
        `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, care_plan_id, service_kind, modality, session_number, starts_at, ends_at, status, completed_at, video_room_id)
         VALUES ($1, $2, $7, $3, 'ONLINE', $4, $5, $5::timestamptz + interval '45 minutes', $6::clinical_core."AppointmentStatus", CASE WHEN $6::text = 'COMPLETED' THEN $5::timestamptz + interval '45 minutes' END, 'k-' || replace(gen_random_uuid()::text, '-', ''))
         ON CONFLICT DO NOTHING RETURNING id`,
        [patient.id, pr.id, kinds[pr.profession], 1 + (slot % 8), starts, status, patient.planId ?? null]);
      if (a && status === "COMPLETED" && slot % 2 === 0) {
        await db.query(
          `INSERT INTO clinical_core.specialist_nps_ratings (appointment_id, specialist_id, score_specialist_0_10, score_platform_0_10) VALUES ($1, $2, $3, $4)`,
          [a.id, pr.id, 8 + (slot % 3), 6 + (slot % 5)]);
      }
    }
  }

  await db.query("COMMIT");
  console.log(`Datos de demostración creados. Usuarios: admin, finanzas, auditoria, psicologa1, psicologo2, psiquiatra-ij y paciente1..6 @${DOMAIN}.`);
} catch (e) {
  await db.query("ROLLBACK").catch(() => undefined);
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await db.end();
}
