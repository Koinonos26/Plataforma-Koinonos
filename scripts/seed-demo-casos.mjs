#!/usr/bin/env node
/**
 * Casos clínicos ficticios para practicar en el entorno de pruebas.
 *
 *   SEED_DATABASE_URL=postgresql://dueño@host/base SEED_DEMO_PASSWORD=… node scripts/seed-demo-casos.mjs
 *
 * - Solo corre con APP_ENV=staging (o fuera de producción) y después de
 *   seed-demo.mjs: usa sus profesionales (psicologa1, psicologo2, psiquiatra-ij).
 * - Es idempotente por caso: si la cuenta ya existe, la salta.
 * - Solo crea cuentas @demo.koinonos.cl. Nombres, RUT y relatos son inventados.
 * - Nombre y RUT se guardan como 0x00 + texto: en pruebas se muestran tal cual,
 *   en producción ese sobre es inválido y no se puede leer.
 */
import { createHash, randomBytes, scrypt as scryptCb } from "node:crypto";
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
if (process.env.APP_ENV === "production" || (process.env.NODE_ENV === "production" && process.env.APP_ENV !== "staging")) throw new Error("seed-demo-casos no corre en producción.");
if (!url) throw new Error("Falta SEED_DATABASE_URL (usuario dueño de la base, no el de la aplicación).");
if (password.length < 12) throw new Error("SEED_DEMO_PASSWORD debe tener al menos 12 caracteres.");

const DOMAIN = "demo.koinonos.cl";
const placeholder = (text) => Buffer.concat([Buffer.from([0]), Buffer.from(text, "utf8")]);
const yearsAgo = (y, m = 3, d = 14) => { const t = new Date(); return `${t.getFullYear() - y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };
/** Reparte un puntaje total en n ítems de 0 a max. */
const items = (total, n, max = 3) => { const a = Array(n).fill(0); for (let i = 0, t = total; t > 0; i = (i + 1) % n) if (a[i] < max) { a[i]++; t--; } return a; };

/**
 * Cada caso muestra una situación distinta del recorrido del paciente.
 * plan: [código, estado, cuotas, cuotas pagadas, pasarela, segunda cuota fallida]
 */
export const CASOS = [
  { local: "caso-nueva", name: "Antonia Fuentes Lagos", rut: "19.456.782-3", age: 27, insurance: "FONASA",
    note: "Recién creó su cuenta: aún no hace el tamizaje ni tiene plan." },
  { local: "caso-tamizaje", name: "Diego Morales Vera", rut: "16.789.234-5", age: 34, insurance: "ISAPRE", isapre: "Colmena",
    triage: { outcome: "STANDARD", light: "YELLOW", phq4: 6, recommended: ["S1", "S2"] },
    plan: ["S1", "PENDING_PAYMENT", [161_500, 161_500, 161_500], 0, "WEBPAY_PLUS"], consent: false,
    note: "Hizo el tamizaje (semáforo amarillo) y le falta firmar el consentimiento y pagar." },
  { local: "caso-seguridad", name: "Javiera Núñez Bravo", rut: "21.234.567-8", age: 21, insurance: "FONASA",
    triage: { outcome: "SAFETY_REVIEW", light: "ORANGE", phq4: 10, recommended: [], blocked: true }, incident: "SUICIDE_RISK_NON_ACUTE",
    note: "Tamizaje con respuesta positiva en ASQ (no agudo): pago bloqueado hasta que el equipo la contacte." },
  { local: "caso-mejora", name: "Ignacio Herrera Pinto", rut: "14.567.890-1", age: 41, insurance: "ISAPRE", isapre: "Banmédica", pro: "psicologa1",
    triage: { outcome: "STANDARD", light: "ORANGE", phq4: 9, recommended: ["S2"] },
    plan: ["S2", "ACTIVE", [170_000, 170_000, 170_000], 2, "ONECLICK"], card: true,
    rom: { PHQ9: [18, 14, 9], GAD7: [15, 11, 7] }, sessions: { done: 9, next: 2 },
    note: "En tratamiento y mejorando: PHQ-9 baja de 18 a 9." },
  { local: "caso-deterioro", name: "Catalina Reyes Ortiz", rut: "17.890.123-4", age: 36, insurance: "FONASA", pro: "psicologo2",
    triage: { outcome: "STANDARD", light: "YELLOW", phq4: 5, recommended: ["FONASA"] },
    plan: ["FONASA", "ACTIVE", [103_334, 103_333, 103_333], 2, "KHIPU"],
    rom: { PHQ9: [8, 13] }, alert: { instrument: "PHQ9", baseline: 8, current: 13 }, sessions: { done: 5, next: 1, noShow: 1 },
    note: "PHQ-9 sube de 8 a 13 en la sesión 5: tiene una alerta temprana abierta en su ficha." },
  { local: "apoderada-castillo", name: "Martina Castillo Ríos", rut: "23.456.789-0", age: 15, insurance: "ISAPRE", isapre: "Consalud", pro: "psiquiatra-ij",
    guardian: { local: "apoderada-castillo", name: "Paula Ríos Mena", rut: "13.579.246-8", relationship: "Madre" },
    triage: { outcome: "STANDARD", light: "YELLOW", phq4: 7, recommended: ["D1"], minor: true },
    plan: ["D1", "ACTIVE", [140_000], 1, "WEBPAY_PLUS"], sessions: { done: 1, next: 1 },
    note: "Adolescente de 15 años: la madre firma el consentimiento y ella da su asentimiento." },
  { local: "caso-alta", name: "Felipe Araya Campos", rut: "10.987.654-3", age: 52, insurance: "ISAPRE", isapre: "Cruz Blanca", pro: "psicologa1",
    triage: { outcome: "STANDARD", light: "YELLOW", phq4: 6, recommended: ["S1"] },
    plan: ["S1", "COMPLETED", [161_500, 161_500, 161_500], 3, "ONECLICK"], rom: { PHQ9: [13, 8, 4] }, sessions: { done: 10, next: 0 },
    note: "Terminó su plan con buena evolución (alta)." },
  { local: "caso-pago-pendiente", name: "Sofía Vargas Jiménez", rut: "18.345.678-9", age: 30, insurance: "ISAPRE", isapre: "Vida Tres", pro: "psicologo2",
    triage: { outcome: "STANDARD", light: "YELLOW", phq4: 5, recommended: ["S2"] },
    plan: ["S2", "ACTIVE", [170_000, 170_000, 170_000], 1, "ONECLICK", true], card: true, sessions: { done: 3, next: 1 },
    note: "Falló el cobro de la segunda cuota: ve el aviso y los reintentos programados." },
  { local: "caso-fonasa", name: "Cristóbal Espinoza Leiva", rut: "8.765.432-1", age: 63, insurance: "FONASA", pro: "psicologa1",
    triage: { outcome: "STANDARD", light: "GREEN", phq4: 3, recommended: ["FONASA"] },
    plan: ["FONASA", "ACTIVE", [103_334, 103_333, 103_333], 1, "WEBPAY_PLUS"], sessions: { done: 2, next: 2 },
    note: "Plan Comunidad Fonasa, adulto mayor." },
];

/* -------------------------------------------------------------------------- */
/* Ficha unificada: episodio, formulación, objetivos y plan de cada caso       */
/* -------------------------------------------------------------------------- */

/** Igual que canonicalJson de src/modules/clinical/domain/notes.ts (la huella debe coincidir). */
const canonicalJson = (v) => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
};
const sha = (v) => createHash("sha256").update(canonicalJson(v), "utf8").digest("hex");

/**
 * Estado del proceso terapéutico de cada caso. Fechas en días desde hoy
 * (negativo = pasado). signedDaysAgo null = borrador.
 */
export const EPISODIOS = {
  "caso-mejora": {
    reason: "Desde que cambié de jefatura no duermo, ando irritable y siento que no doy más en el trabajo.",
    formulation: { signedDaysAgo: 46, content: {
      presenting: "Síntomas depresivos moderados (PHQ-9 18) con insomnio de conciliación e irritabilidad, de 4 meses de evolución, que afectan su desempeño laboral y la relación con su pareja.",
      predisposing: "Estilo perfeccionista desde la adolescencia; padre exigente. Episodio depresivo leve a los 28 años, sin tratamiento.",
      precipitating: "Cambio de jefatura con aumento de metas y críticas públicas en reuniones.",
      perpetuating: "Rumiación nocturna sobre el trabajo, uso del celular hasta tarde, abandono del deporte y aislamiento de amigos.",
      protective: "Pareja contenedora, buena adherencia a sesiones, participación en su comunidad de fe.",
      hypothesis: "La crítica pública activó una creencia de insuficiencia que la rumiación y el retiro de actividades gratificantes mantienen; recuperar rutinas de sueño y actividad y trabajar la creencia debería bajar los síntomas.",
    } },
    goals: [
      { title: "Volver a dormir de corrido", criterion: "Duerme 6 horas o más, 5 noches por semana, durante 1 mes", daysAgo: 44, status: "ACHIEVED", closedDaysAgo: 4 },
      { title: "Retomar el fútbol con amigos", criterion: "Juega al menos una vez por semana durante 4 semanas", daysAgo: 44 },
      { title: "Responder a las críticas de mi jefe sin quedarme pegado días", criterion: "Lo conversa en sesión en menos de 48 horas y no rumia más de una noche", daysAgo: 44 },
    ],
    plan: { signedDaysAgo: 44, content: {
      interventions: "Terapia cognitivo-conductual: higiene del sueño y control de estímulos (sesiones 2 a 4), activación conductual (4 a 7) y reestructuración de la creencia de insuficiencia (6 a 10). Ensayo de respuestas asertivas.",
      frequency: "WEEKLY", estimatedSessions: 12, measures: ["PHQ9", "GAD7"], otherMeasures: "", agreedWithPatient: true,
    } },
  },
  "caso-deterioro": {
    reason: "Me cuesta levantarme y todo me da lo mismo, desde que mi mamá se enfermó.",
    formulation: { signedDaysAgo: 30, content: {
      presenting: "Ánimo bajo y anhedonia leve (PHQ-9 8) asociados a sobrecarga como cuidadora principal de su madre.",
      predisposing: "Hija mayor, rol de cuidadora desde la infancia.",
      precipitating: "Diagnóstico de enfermedad de Parkinson de la madre hace 6 meses.",
      perpetuating: "Asume sola todos los cuidados, no pide ayuda a sus hermanos y dejó sus espacios personales.",
      protective: "Trabajo estable, vínculo cercano con una amiga.",
      hypothesis: "La sobrecarga de cuidado sin redistribución de tareas mantiene el agotamiento; repartir el cuidado y recuperar espacios propios debería frenar el deterioro.",
    } },
    goals: [
      { title: "Repartir el cuidado de mi mamá con mis hermanos", criterion: "Al menos 2 días por semana a cargo de otro familiar", daysAgo: 29 },
      { title: "Tener un espacio para mí", criterion: "Una actividad personal semanal durante 4 semanas", daysAgo: 29 },
    ],
    plan: { signedDaysAgo: 28, content: {
      interventions: "Psicoeducación sobre sobrecarga del cuidador, resolución de problemas para redistribuir tareas, sesión familiar con hermanos y activación conductual.",
      frequency: "WEEKLY", estimatedSessions: 8, measures: ["PHQ9"], otherMeasures: "Escala de sobrecarga de Zarit", agreedWithPatient: true,
    } },
  },
  "caso-fonasa": {
    reason: "Desde que jubilé me siento inútil y paso todo el día en la casa.",
    formulation: { signedDaysAgo: null, content: {
      presenting: "Ánimo bajo leve tras la jubilación, con pérdida de rutinas y de sentido.",
      predisposing: "", precipitating: "Jubilación hace 5 meses.", perpetuating: "", protective: "Esposa y nietos cercanos.", hypothesis: "",
    } },
  },
  "caso-pago-pendiente": { reason: "Tengo ataques de angustia en el metro y ya no quiero salir." },
  "apoderada-castillo": { reason: "Mi hija no quiere ir al colegio y se encierra en su pieza (madre). No me entienden (Martina)." },
};

async function seedEpisodes(db) {
  let made = 0;
  for (const c of CASOS) {
    const spec = EPISODIOS[c.local];
    if (!spec) continue;
    const pat = (await db.query(`SELECT id FROM clinical_core.patients WHERE rut_hash = encode(sha256(convert_to('demo:' || $1, 'UTF8')), 'hex')`, [c.rut])).rows[0];
    if (!pat) continue;
    if ((await db.query(`SELECT 1 FROM clinical_core.care_episodes WHERE patient_id = $1`, [pat.id])).rowCount) continue;
    const pro = (await db.query(
      `SELECT p.id FROM clinical_core.care_team_members t JOIN clinical_core.practitioners p ON p.id = t.practitioner_id
        WHERE t.patient_id = $1 ORDER BY t.is_lead DESC LIMIT 1`, [pat.id])).rows[0];
    if (!pro) continue;
    const first = (await db.query(`SELECT min(starts_at) AS t FROM clinical_core.appointments WHERE patient_id = $1`, [pat.id])).rows[0].t;
    const openedAt = new Date((first ? new Date(first).getTime() : Date.now()) - 2 * 864e5);
    const ago = (d) => new Date(Date.now() - d * 864e5);
    await db.query("BEGIN");
    try {
      const ep = (await db.query(
        `INSERT INTO clinical_core.care_episodes (patient_id, opened_by, reason_enc, opened_at) VALUES ($1, $2, $3, $4) RETURNING id`,
        [pat.id, pro.id, placeholder(spec.reason), openedAt])).rows[0].id;
      const doc = async (table, d) => {
        await db.query(
          `INSERT INTO clinical_core.${table} (episode_id, patient_id, version, author_id, status, content_enc, content_sha256, created_at, updated_at, signed_at)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $7, $8)`,
          [ep, pat.id, pro.id, d.signedDaysAgo == null ? "DRAFT" : "SIGNED", placeholder(JSON.stringify(d.content)), sha(d.content),
            ago(d.signedDaysAgo ?? 1), d.signedDaysAgo == null ? null : ago(d.signedDaysAgo)]);
      };
      if (spec.formulation) await doc("case_formulations", spec.formulation);
      for (const g of spec.goals ?? []) {
        const row = (await db.query(
          `INSERT INTO clinical_core.treatment_goals (episode_id, patient_id, created_by, title_enc, criterion_enc, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [ep, pat.id, pro.id, placeholder(g.title), placeholder(g.criterion), ago(g.daysAgo)])).rows[0].id;
        if (g.status) await db.query(`UPDATE clinical_core.treatment_goals SET status = $2, closed_at = $3 WHERE id = $1`, [row, g.status, ago(g.closedDaysAgo ?? 0)]);
      }
      if (spec.plan) await doc("treatment_plans", spec.plan);
      await db.query(`UPDATE clinical_core.clinical_notes SET episode_id = $1 WHERE patient_id = $2 AND episode_id IS NULL AND status = 'DRAFT'`, [ep, pat.id]);
      await db.query("COMMIT");
      made++;
    } catch (e) {
      await db.query("ROLLBACK").catch(() => undefined);
      console.warn(`Casos de práctica: no se pudo crear el episodio de ${c.local}: ${e instanceof Error ? e.message : e}`);
    }
  }
  console.log(`Casos de práctica: ${made} episodios de atención creados.`);
}

async function main() {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  try {
    const pros = {};
    for (const r of (await db.query(
      `SELECT split_part(u.email::text, '@', 1) AS local, p.id, p.profession FROM clinical_core.practitioners p JOIN platform.users u ON u.id = p.user_id WHERE u.email::text LIKE $1`, [`%@${DOMAIN}`])).rows) pros[r.local] = r;
    if (!pros.psicologa1) { console.log("Casos de práctica: faltan los profesionales de seed-demo.mjs; se omiten."); return; }
    const tpl = {};
    for (const r of (await db.query(`SELECT id, version FROM clinical_core.consent_templates`)).rows) tpl[r.version.split("-1")[0]] = r.id;

    // Reparación: los pacientes demo quedan en el equipo de cuidado de los profesionales demo
    // que los atienden; así su nombre se ve en la agenda y la ficha del profesional.
    await db.query(
      `INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
       SELECT DISTINCT a.patient_id, a.practitioner_id, false FROM clinical_core.appointments a
         JOIN clinical_core.practitioners p ON p.id = a.practitioner_id JOIN platform.users u ON u.id = p.user_id
        WHERE u.email::text LIKE $1
       ON CONFLICT DO NOTHING`, [`%@${DOMAIN}`]);

    const hash = await hashPassword(password);
    let created = 0;
    for (const c of CASOS) {
      const login = c.guardian ? c.guardian.local : c.local;
      if (await one(`SELECT 1 FROM platform.users WHERE email = $1::citext`, [`${login}@${DOMAIN}`])) continue;
      await db.query("BEGIN");
      try {
      const newUser = async (local, name, role) => {
        const u = await one(`INSERT INTO platform.users (email, display_name, phone_e164, password_hash, updated_at) VALUES ($1, $2, '+56900000000', $3, now()) RETURNING id`,
          [`${local}@${DOMAIN}`, name, hash]);
        await db.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)`, [u.id, role]);
        return u.id;
      };
      const minor = Boolean(c.guardian);
      const uid = await newUser(minor ? c.guardian.local : c.local, minor ? c.guardian.name : c.name, minor ? "GUARDIAN" : "PATIENT");
      const patient = await one(
        `INSERT INTO clinical_core.patients (user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance, isapre_name, region, commune, updated_at)
         VALUES ($1, $2, encode(sha256(convert_to('demo:' || $3, 'UTF8')), 'hex'), $4, $5, $6, $7, 'Metropolitana', 'Santiago', now()) RETURNING id`,
        [minor ? null : uid, placeholder(c.rut), c.rut, placeholder(c.name), yearsAgo(c.age), c.insurance, c.isapre ?? null]);
      if (minor) {
        await db.query(
          `INSERT INTO clinical_core.legal_representatives (patient_id, user_id, rut_enc, rut_hash, full_name_enc, relationship)
           VALUES ($1, $2, $3, encode(sha256(convert_to('demo:' || $4, 'UTF8')), 'hex'), $5, $6)`,
          [patient.id, uid, placeholder(c.guardian.rut), c.guardian.rut, placeholder(c.guardian.name), c.guardian.relationship]);
      }
      const pro = c.pro ? pros[c.pro] : null;
      if (pro) await db.query(`INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`, [patient.id, pro.id]);

      let triageId = null;
      if (c.triage) {
        const t = c.triage;
        triageId = (await one(
          `INSERT INTO clinical_core.triage_sessions (patient_id, consultant_type, entry_channel, answers_enc, phq4_score, outcome, light, recommended_plans, blocked_plans, checkout_blocked, engine_version, completed_at)
           VALUES ($1, $2, 'WEB', '\\x00', $3, $4, $5, $6, $7, $8, 'triage-2.0.0', now() - interval '25 days') RETURNING id`,
          [patient.id, t.minor ? "MINOR_UNDER_18" : "ADULT", t.phq4, t.outcome, t.light, t.recommended, t.blocked ? ["S1", "S2", "S3", "S4", "D1", "D2"] : [], Boolean(t.blocked)])).id;
      }
      if (c.incident) {
        await db.query(`INSERT INTO clinical_core.safety_incidents (kind, patient_id, triage_session_id, emergency_line_shown, created_at) VALUES ($1, $2, $3, true, now() - interval '3 hours')`,
          [c.incident, patient.id, triageId]);
      }
      if (c.consent !== false && c.plan) {
        const signed = async (version, role) => {
          if (!tpl[version]) return;
          const k = await one(`INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash) VALUES ($1, $2, $3, repeat('e', 64)) RETURNING id`, [patient.id, tpl[version], role]);
          await db.query(`UPDATE clinical_core.consents SET status = 'SIGNED', otp_hash = repeat('f', 64), signer_ip = '127.0.0.1', signed_at = now() - interval '24 days' WHERE id = $1`, [k.id]);
        };
        if (minor) { await signed("nna-representante", "LEGAL_REPRESENTATIVE"); await signed("nna-asentimiento", "MINOR_ASSENT"); }
        else await signed("adulto", "PATIENT");
      }

      let planId = null;
      if (c.plan) {
        const [code, status, cuotas, paidCount, gateway, failSecond] = c.plan;
        const net = cuotas.reduce((a, b) => a + b, 0);
        const done = status === "COMPLETED";
        planId = (await one(
          `INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, funding_source, list_price_clp, net_price_clp, installments, sessions_total, started_at, ends_at, validity_days)
           VALUES ($1, $2, $3, 'PRIVATE', $4, $4, $5, '{}'::jsonb, $6, $7, 90) RETURNING id`,
          [patient.id, code, status, net, cuotas.length,
            status === "PENDING_PAYMENT" ? null : new Date(Date.now() - (done ? 100 : 24) * 864e5),
            status === "PENDING_PAYMENT" ? null : new Date(Date.now() + (done ? -10 : 66) * 864e5)])).id;
        for (let i = 0; i < cuotas.length; i++) {
          const paid = i < paidCount;
          const failed = !paid && failSecond && i === 1;
          const pay = await one(
            `INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, payer_user_id, care_plan_id, patient_id, installment_no, due_on, paid_at, buy_order, failure_code)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::smallint, current_date + 30 * ($8::int - 1) - 24, $9, $10, $11) RETURNING id`,
            [`demo:${planId}:${i + 1}`, gateway, paid ? "PAID" : failed ? "FAILED" : "PENDING", cuotas[i], uid, planId, patient.id, i + 1,
              paid ? new Date(Date.now() - (24 - 30 * i) * 864e5) : null, `KDEMO${randomBytes(6).toString("hex")}`, failed ? "TBK_-1" : null]);
          if (paid && cuotas[i] > 0) {
            await db.query(`INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, iva_clp, total_clp, description, payment_id)
              VALUES ($1, 'SPA', 41, 'QUEUED', 0, $2, 0, $2, $3, $4)`, [`demo:b41:${pay.id}`, cuotas[i], `Plan ${code} · cuota ${i + 1} de ${cuotas.length}`, pay.id]);
          }
          if (failed) {
            await db.query(`INSERT INTO billing.payment_attempts (payment_id, attempt_no, scheduled_for, executed_at, response_code)
              VALUES ($1, 1, now() - interval '2 days', now() - interval '2 days', 'TBK_-1'), ($1, 2, now() + interval '1 day', NULL, NULL), ($1, 3, now() + interval '5 days', NULL, NULL)`, [pay.id]);
          }
        }
      }
      if (c.card) {
        await db.query(`INSERT INTO billing.card_inscriptions (user_id, username, status, tbk_user_enc, card_type, card_last4, activated_at)
          VALUES ($1, $2, 'ACTIVE', '\\x00', 'Visa', $3, now() - interval '24 days')`, [uid, `k-${uid}`, String(1000 + (created * 137) % 9000)]);
      }

      // Sesiones: pasadas cada 7 días hacia atrás y futuras cada 7 días hacia adelante, a las 9:00.
      if (pro && c.sessions) {
        const kind = pro.profession === "PSIQUIATRIA_IJ" ? "PSYCHIATRY_IJ" : "PSYCHOTHERAPY";
        const at = (days) => {
          const d = new Date(Date.now() + days * 864e5);
          while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + (days < 0 ? -1 : 1));
          d.setUTCHours(12, 0, 0, 0); // 9:00 en Chile (UTC-3)
          return d;
        };
        const rows = [];
        for (let i = c.sessions.done; i >= 1; i--) rows.push({ starts: at(-7 * i + (created % 3)), status: c.sessions.noShow && i === 2 ? "NO_SHOW" : "COMPLETED" });
        for (let i = 1; i <= c.sessions.next; i++) rows.push({ starts: at(7 * i - 5 + (created % 3)), status: "SCHEDULED" });
        let n = 0;
        for (const r of rows) {
          n++;
          await db.query(
            `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, care_plan_id, service_kind, modality, session_number, starts_at, ends_at, status, completed_at, video_room_id)
             VALUES ($1, $2, $3, $4, 'ONLINE', $5, $6, $6::timestamptz + interval '45 minutes', $7::clinical_core."AppointmentStatus", CASE WHEN $7::text = 'COMPLETED' THEN $6::timestamptz + interval '45 minutes' END, 'k-' || replace(gen_random_uuid()::text, '-', ''))
             ON CONFLICT DO NOTHING`, [patient.id, pro.id, planId, kind, n, r.starts, r.status]);
        }
      }

      if (c.rom) {
        for (const [instrument, scores] of Object.entries(c.rom)) {
          const n = instrument === "PHQ9" ? 9 : 7;
          for (let k = 0; k < scores.length; k++) {
            const s = items(scores[k], n);
            await db.query(
              `INSERT INTO clinical_core.rom_assessments (patient_id, care_plan_id, instrument, session_number, status, item_scores, total_score, item9_score, sent_at, completed_at)
               VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $7, now() - make_interval(days => $8), now() - make_interval(days => $8))`,
              [patient.id, planId, instrument, [1, 5, 9][k], s, scores[k], instrument === "PHQ9" ? 0 : null, 7 * ([1, 5, 9][scores.length - 1] - [1, 5, 9][k]) + 2]);
          }
        }
      }
      if (c.alert) {
        await db.query(`INSERT INTO clinical_core.early_warning_alerts (patient_id, reason, instrument, baseline, current) VALUES ($1, $2, $3, $4, $5)`,
          [patient.id, `${c.alert.instrument === "PHQ9" ? "PHQ-9" : c.alert.instrument} subió de ${c.alert.baseline} a ${c.alert.current} puntos`, c.alert.instrument, c.alert.baseline, c.alert.current]);
      }
      await db.query("COMMIT");
      created++;
      } catch (e) {
        // Un caso con error no detiene la compilación: se informa y se sigue con el resto.
        await db.query("ROLLBACK").catch(() => undefined);
        console.warn(`Casos de práctica: no se pudo crear ${login}: ${e instanceof Error ? e.message : e}`);
      }
    }
    console.log(`Casos de práctica: ${created} creados, ${CASOS.length - created} ya existían.`);
    await seedEpisodes(db);
  } finally {
    await db.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => console.warn(`Casos de práctica omitidos: ${e instanceof Error ? e.message : e}`));
}
