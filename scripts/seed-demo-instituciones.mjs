#!/usr/bin/env node
/**
 * Escenario institucional ficticio para el entorno de pruebas: un colegio y
 * una empresa conectados con la parte clínica.
 *
 *   SEED_DATABASE_URL=postgresql://dueño@host/base SEED_DEMO_PASSWORD=… node scripts/seed-demo-instituciones.mjs
 *
 * - Solo corre con APP_ENV=staging (o fuera de producción) y después de
 *   seed-demo.mjs y seed-demo-casos.mjs: usa su administración, sus
 *   profesionales y dos casos de práctica (Martina Castillo e Ignacio Herrera).
 * - Es idempotente por institución: si ya existe su enlace de convenio, la salta.
 * - Solo crea cuentas @demo.koinonos.cl. Instituciones, cursos y códigos de
 *   estudiantes son inventados; los estudiantes se identifican con un código
 *   interno, nunca con RUT.
 * - Enciende los programas Ola 1 en esta base (solo pruebas).
 *
 * Colegio: tamizaje por curso, CICO, protocolos, derivaciones Fast-Track (una
 * ya usada por la familia de Martina), capacitación y carpeta SEP.
 * Empresa: IDOK-42 cerrada y otra en curso, bolsa institucional con consumos,
 * Retorno al Trabajo de Ignacio con consentimiento y retainer de crisis.
 */
import { randomBytes, scrypt as scryptCb } from "node:crypto";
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
if (process.env.APP_ENV === "production" || (process.env.NODE_ENV === "production" && process.env.APP_ENV !== "staging")) throw new Error("seed-demo-instituciones no corre en producción.");
if (!url) throw new Error("Falta SEED_DATABASE_URL (usuario dueño de la base, no el de la aplicación).");
if (password.length < 12) throw new Error("SEED_DEMO_PASSWORD debe tener al menos 12 caracteres.");

const DOMAIN = "demo.koinonos.cl";
const OLA1_FLAGS = ["ola1.craft_families", "ola1.return_to_work_oms", "ola1.crisis_grief", "ola1.institutional_unach_cala"];

/** Debe coincidir con idok42 de src/config/koinonos.config.ts (thresholdsSnapshot). */
const IDOK_VERSION = "v0.9-draft";
const IDOK_THRESHOLDS = {
  scale: { min: 1, max: 5 }, orientation: "RISK_HIGHER_IS_WORSE", decimals: 1,
  cuts: [{ band: "VERDE", min: 1.0, max: 2.2 }, { band: "AMARILLO", min: 2.3, max: 3.3 }, { band: "ROJO", min: 3.4, max: 5.0 }],
};

export const COLEGIO = {
  name: "Colegio Los Aromos (demo)",
  slug: "colegio-los-aromos-demo",
  rbd: "99901-1",
  students: 420,
  sep: true,
  coordinator: { local: "coordinador-colegio", name: "Carolina Muñoz (coordinadora de convivencia, demo)" },
  /** [curso, ciclo, respondentes, salud completa, vulnerables, sintomáticos contentos, en riesgo, internalizante] */
  screening: [
    ["5.° básico A", "BASICA_2", 28, 19, 4, 3, 2, 3],
    ["5.° básico B", "BASICA_2", 27, 17, 5, 2, 3, 4],
    ["6.° básico A", "BASICA_2", 30, 18, 5, 4, 3, 5],
    ["7.° básico A", "BASICA_2", 31, 16, 6, 4, 5, 7],
    ["8.° básico A", "BASICA_2", 29, 16, 5, 3, 5, 7],
    ["8.° básico B (grupo pequeño)", "BASICA_2", 3, 2, 1, 0, 0, 0],
    ["1.° medio A", "MEDIA", 33, 15, 8, 3, 7, 10],
    ["2.° medio A", "MEDIA", 32, 14, 8, 4, 6, 9],
  ],
  cico: [
    { ref: "EST-0412", course: "7.° básico A", mentor: "Profesora jefe 7.° A", goal: 80, days: 15, rate: 0.72 },
    { ref: "EST-0587", course: "1.° medio A", mentor: "Orientador", goal: 80, days: 10, rate: 0.86 },
  ],
  protocols: [
    { protocol: "SUICIDAL_BEHAVIOR", ref: "EST-0587", course: "1.° medio A",
      summary: "Estudiante comenta a una compañera que \"no quiere seguir\". Se activa protocolo y se contacta a la familia.",
      steps: ["Contención inicial, entrevista con la estudiante y aviso al apoderado el mismo día."], referral: true },
    { protocol: "DIGITAL_VIOLENCE", ref: "EST-0233", course: "8.° básico A",
      summary: "Publicación ofensiva en un grupo de mensajería del curso sobre un compañero.",
      steps: ["Resguardo del afectado y registro de evidencia.", "Entrevistas con los involucrados y sus familias.", "Medidas formativas acordadas y seguimiento a 10 días: sin nuevos episodios."] },
  ],
};

export const EMPRESA = {
  name: "Constructora Cordillera (demo)",
  slug: "constructora-cordillera-demo",
  hr: { local: "rrhh-empresa", name: "Andrés Soto (Recursos Humanos, demo)" },
  /** Unidad, tipo de respondente, n y nivel de riesgo (1 = bajo, 5 = alto). */
  closedCampaign: {
    title: "IDOK-42 Constructora Cordillera, primer semestre",
    units: [["Obra y terreno", "COLLABORATOR", 9, 3.8], ["Oficina central", "COLLABORATOR", 7, 2.4], ["Jefaturas", "LEADER", 5, 2.9], ["Bodega", "COLLABORATOR", 3, 3.0]],
  },
  openCampaign: { title: "IDOK-42 Constructora Cordillera, segundo semestre", units: [["Obra y terreno", "COLLABORATOR", 3, 3.2], ["Oficina central", "COLLABORATOR", 1, 2.2]] },
  bag: { composition: { PSYCHOTHERAPY: 40, PSYCHIATRY: 6 }, used: { PSYCHOTHERAPY: 11, PSYCHIATRY: 2 } },
};

export const SOSTENEDOR = {
  name: "Fundación Educacional Cordillera (demo)",
  slug: "fundacion-cordillera-demo",
  director: { local: "sostenedor", name: "Marcela Vidal (dirección de la fundación, demo)" },
  /** Segundo colegio de la red, con menos alerta que Los Aromos. */
  school: {
    name: "Colegio Valle Verde (demo)", slug: "colegio-valle-verde-demo", rbd: "99902-3", students: 310, sep: false,
    screening: [
      ["5.° básico A", "BASICA_2", 30, 23, 3, 2, 2, 3],
      ["6.° básico A", "BASICA_2", 29, 22, 3, 2, 2, 2],
      ["7.° básico A", "BASICA_2", 31, 22, 4, 3, 2, 3],
      ["1.° medio A", "MEDIA", 28, 19, 4, 3, 2, 3],
    ],
  },
  campaign: {
    title: "IDOK-42 Fundación Cordillera, docentes y asistentes",
    units: [["Docentes Los Aromos", "COLLABORATOR", 8, 3.6], ["Docentes Valle Verde", "COLLABORATOR", 7, 2.6], ["Asistentes de la educación", "COLLABORATOR", 6, 3.0], ["Equipos directivos", "LEADER", 5, 2.8]],
  },
  bag: { composition: { PSYCHOTHERAPY: 30, PSYCHIATRY: 4 }, used: { PSYCHOTHERAPY: 6, PSYCHIATRY: 1 } },
};

/** Respuestas IDOK-42 con un nivel de riesgo aproximado (ya orientado: los ítems (R) se invierten aquí). */
function idokAnswers(items, type, level, rnd) {
  const out = {};
  for (const it of items) {
    if (it.block === "PASTORAL") continue;
    if (it.collaborators_only && type !== "COLLABORATOR") continue;
    // En AWS12 y HOL8 un puntaje alto es bueno; en BAT12 y RUMOR_KARIN, malo.
    const goodHigh = it.block === "AWS12" || it.block === "HOL8";
    let risk = Math.round(Math.min(5, Math.max(1, level + (rnd() - 0.5) * 2)));
    let raw = goodHigh ? 6 - risk : risk;
    if (it.reversed) raw = 6 - raw;
    out[it.code] = raw;
  }
  return out;
}

/** Generador pseudoaleatorio con semilla, para que el escenario sea siempre igual. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const businessDaysBack = (n) => {
  const out = [];
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  while (out.length < n) {
    if (d.getDay() !== 0 && d.getDay() !== 6) out.push(d.toISOString().slice(0, 10));
    d.setDate(d.getDate() - 1);
  }
  return out.reverse();
};

async function main() {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  try {
    const admin = await one(`SELECT id FROM platform.users WHERE email = $1`, [`admin@${DOMAIN}`]);
    if (!admin) { console.log("Instituciones de práctica: falta la cuenta admin@demo (seed-demo.mjs). Se omite."); return; }
    const hash = await hashPassword(password);
    const pro = async (local) => (await one(
      `SELECT p.id FROM clinical_core.practitioners p JOIN platform.users u ON u.id = p.user_id WHERE u.email = $1`, [`${local}@${DOMAIN}`]))?.id;
    const patientByRut = async (rut) => (await one(
      `SELECT id FROM clinical_core.patients WHERE rut_hash = encode(sha256(convert_to('demo:' || $1, 'UTF8')), 'hex')`, [rut]))?.id;

    /** Abre una transacción con el contexto de la administración demo (las funciones de la base lo exigen). */
    const asAdmin = async (fn) => {
      await db.query("BEGIN");
      try {
        await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.role', 'ADMIN', true)`, [admin.id]);
        const r = await fn();
        await db.query("COMMIT");
        return r;
      } catch (e) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw e;
      }
    };
    async function orgUser(local, name, role, orgId) {
      const u = await one(
        `INSERT INTO platform.users (email, display_name, phone_e164, password_hash, updated_at) VALUES ($1, $2, '+56900000000', $3, now())
         ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id`, [`${local}@${DOMAIN}`, name, hash]);
      await db.query(
        `INSERT INTO platform.user_roles (user_id, role, organization_id) SELECT $1, $2, $3
          WHERE NOT EXISTS (SELECT 1 FROM platform.user_roles WHERE user_id = $1 AND role = $2 AND organization_id = $3)`, [u.id, role, orgId]);
      return u.id;
    }

    // ------------------------------------------------------------ Ola 1
    for (const key of OLA1_FLAGS) {
      await db.query(
        `INSERT INTO platform.system_feature_flags (key, enabled, description, updated_by, updated_at) VALUES ($1, true, $2, $3, now())
         ON CONFLICT (key) DO UPDATE SET enabled = true, updated_at = now()`,
        [key, "Encendido en el entorno de pruebas (escenario institucional)", admin.id]);
    }

    // ------------------------------------------------------------ Colegio
    if (await one(`SELECT 1 FROM platform.organizations WHERE access_slug = $1`, [COLEGIO.slug])) {
      console.log("Instituciones de práctica: el colegio ya existe.");
    } else await asAdmin(async () => {
      const c = COLEGIO;
      const org = await one(`INSERT INTO platform.organizations (kind, name, access_slug) VALUES ('SCHOOL', $1, $2) RETURNING id`, [c.name, c.slug]);
      const school = await one(
        `INSERT INTO education.schools (organization_id, rbd, student_count, segment, sep_funded) VALUES ($1, $2, $3, 'STANDARD', $4) RETURNING id`,
        [org.id, c.rbd, c.students, c.sep]);
      await orgUser(c.coordinator.local, c.coordinator.name, "SCHOOL_COORD", org.id);
      const year = new Date().getFullYear();
      for (const [course, cycle, n, ok, vul, sym, tro, intl] of c.screening) {
        await db.query(
          `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health, vulnerable, symptomatic_but_content, troubled, internalizing_flags, entered_by)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [school.id, year, course, cycle, n, ok, vul, sym, tro, intl, admin.id]);
      }
      const rnd = seeded(7);
      for (const s of c.cico) {
        const days = businessDaysBack(s.days);
        const st = await one(
          `INSERT INTO education.cico_students (school_id, student_ref, course_label, mentor_label, goal_pct, started_on, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [school.id, s.ref, s.course, s.mentor, s.goal, days[0], admin.id]);
        for (const [i, day] of days.entries()) {
          // Tendencia al alza: empieza bajo la meta y mejora con los días.
          const p = Math.min(10, Math.max(3, Math.round(10 * (s.rate - 0.15 + (0.3 * i) / days.length) + (rnd() - 0.5) * 2)));
          await db.query(
            `INSERT INTO education.cico_points (cico_student_id, day, points_earned, points_possible, recorded_by) VALUES ($1, $2, $3, 10, $4)`,
            [st.id, day, p, admin.id]);
        }
      }
      {
        for (const p of c.protocols) {
          const pc = await one(
            `INSERT INTO education.protocol_cases (school_id, protocol, student_ref, course_label, summary, due_24h_at, due_48h_at, due_10d_at)
             VALUES ($1, $2, $3, $4, $5, now(), now(), now()) RETURNING id`, [school.id, p.protocol, p.ref, p.course, p.summary]);
          for (const [i, note] of p.steps.entries()) {
            await db.query(`SELECT education.complete_protocol_step($1, $2, $3)`, [pc.id, i + 1, note]);
          }
          if (p.referral) await db.query(`SELECT education.issue_school_referral($1, $2)`, [school.id, pc.id]);
        }
        // Derivación ya usada: la familia de Martina Castillo ingresó con este código.
        const code = (await one(`SELECT education.issue_school_referral($1, NULL) AS code`, [school.id])).code;
        const martina = await patientByRut("23.456.789-0");
        if (martina) {
          await db.query(`UPDATE education.school_referrals SET status = 'REDEEMED', redeemed_at = now() - interval '12 days' WHERE referral_code = $1`, [code]);
          await db.query(
            `UPDATE clinical_core.triage_sessions SET school_referral_code = $1, entry_channel = 'COLEGIO_ADVENTISTA', origin_org_id = $3
              WHERE id = (SELECT id FROM clinical_core.triage_sessions WHERE patient_id = $2 ORDER BY completed_at DESC NULLS LAST LIMIT 1)`,
            [code, martina, org.id]);
        }
        await db.query(
          `INSERT INTO education.training_records (school_id, title, held_at, attendees, facilitator, created_by)
           VALUES ($1, 'Primeros auxilios psicológicos para docentes', now() - interval '20 days', 34, 'Equipo Koinonos', $2)`, [school.id, admin.id]);
        const prev = new Date(); prev.setDate(1); prev.setMonth(prev.getMonth() - 1);
        await db.query("SAVEPOINT sep");
        await db.query(`SELECT education.generate_sep_folder($1, $2::date)`, [school.id, prev.toISOString().slice(0, 10)])
          .catch(() => db.query("ROLLBACK TO SAVEPOINT sep"));
      }
      console.log(`Instituciones de práctica: colegio creado (${c.name}).`);
    });

    // ------------------------------------------------------------ Empresa
    if (await one(`SELECT 1 FROM platform.organizations WHERE access_slug = $1`, [EMPRESA.slug])) {
      console.log("Instituciones de práctica: la empresa ya existe.");
    } else await asAdmin(async () => {
      const e = EMPRESA;
      const org = await one(`INSERT INTO platform.organizations (kind, name, access_slug) VALUES ('COMPANY', $1, $2) RETURNING id`, [e.name, e.slug]);
      await orgUser(e.hr.local, e.hr.name, "ORG_CLIENT_ADMIN", org.id);
      const items = (await db.query(`SELECT code, block, reversed, collaborators_only FROM org_anonymous.idok_items ORDER BY code`)).rows;
      const rnd = seeded(42);
      const today = new Date().toISOString().slice(0, 10);
      const daysFrom = (d) => { const t = new Date(); t.setDate(t.getDate() + d); return t.toISOString().slice(0, 10); };

      {
        const campaign = async (spec, opens, closes) => {
          const r = await one(
            `SELECT * FROM org_anonymous.create_idok_campaign($1, $2, $3::date, $4::date, false, $5::text[], $6, $7::jsonb, 'PROVISIONAL')`,
            [org.id, spec.title, opens, closes, spec.units.map((u) => u[0]), IDOK_VERSION, JSON.stringify(IDOK_THRESHOLDS)]);
          const units = (await db.query(`SELECT id, label FROM org_anonymous.idok_units WHERE campaign_id = $1`, [r.campaign_id])).rows;
          for (const [label, type, n, level] of spec.units) {
            const unit = units.find((u) => u.label === label);
            for (let i = 0; i < n; i++) {
              await db.query(`SELECT org_anonymous.submit_idok($1, $2, $3, $4::jsonb)`,
                [r.qr_token, unit.id, type, JSON.stringify(idokAnswers(items, type, level, rnd))]);
            }
          }
          return r.campaign_id;
        };
        // Primera encuesta: se responde y se cierra ayer para que RR.HH. vea el reporte.
        const closedId = await campaign(e.closedCampaign, daysFrom(-30), today);
        await db.query(`UPDATE org_anonymous.idok_campaigns SET closes_on = $2::date WHERE id = $1`, [closedId, daysFrom(-1)]);
        const bodega = await one(`SELECT id FROM org_anonymous.idok_units WHERE campaign_id = $1 AND label = 'Bodega'`, [closedId]);
        const obra = await one(`SELECT id FROM org_anonymous.idok_units WHERE campaign_id = $1 AND label = 'Obra y terreno'`, [closedId]);
        await db.query(`SELECT org_anonymous.set_unit_merge($1, $2)`, [bodega.id, obra.id]);
        await campaign(e.openCampaign, daysFrom(-3), daysFrom(14));
      }

      // Bolsa institucional con consumos (sin identidad).
      const bag = await one(
        `INSERT INTO org_anonymous.pae_bags (client_ref, kind, composition, credits_total, valid_from, valid_until)
         VALUES ($1, 'INSTITUTIONAL', $2::jsonb, 1, $3::date, $4::date) RETURNING id, public_number`,
        [org.id, JSON.stringify(e.bag.composition), daysFrom(-60), daysFrom(300)]);
      for (const [kind, n] of Object.entries(e.bag.used)) {
        for (let i = 0; i < n; i++) {
          await db.query(`INSERT INTO org_anonymous.pae_consumptions (bag_id, service_kind, executed_on) VALUES ($1, $2, $3::date)`,
            [bag.id, kind, daysFrom(-55 + i * 4)]);
        }
      }

      // Retorno al Trabajo: Ignacio Herrera (caso de práctica), con consentimiento para informar a RR.HH.
      const ignacio = await patientByRut("14.567.890-1");
      const psicologa = await pro("psicologa1");
      if (ignacio && psicologa) {
        const rtw = await one(
          `INSERT INTO clinical_core.rtw_cases (patient_id, employer_org_id, lead_practitioner_id, started_on, employer_share_consent)
           VALUES ($1, $2, $3, $4::date, true) RETURNING id, started_on`, [ignacio, org.id, psicologa, daysFrom(-24)]);
        await db.query(
          `UPDATE clinical_core.rtw_milestones SET done_on = due_on
            WHERE case_id = $1 AND due_on <= current_date AND kind IN ('READINESS','PSYCHOTHERAPY','TRIPARTITE')`, [rtw.id]);
      }

      // Crisis y Duelo: retainer vigente y una contención ya cerrada.
      const retainer = await one(
        `INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until, fee_uf, included_interventions)
         VALUES ($1, $2::date, $3::date, 25, 2) RETURNING id`, [org.id, daysFrom(-90), daysFrom(275)]);
      const psicologo = await pro("psicologo2");
      await db.query(
        `INSERT INTO clinical_core.crisis_activations (organization_id, retainer_id, kind, event_type, sites, summary, requested_at, sla_due_at,
                                                       first_response_at, lead_practitioner_id, closed_at, followup_due_on, followup_done_on,
                                                       billable_uf, pricing_status, billing_note)
         VALUES ($1, $2, 'BRIEF_CONTAINMENT', 'FALLECIMIENTO', '{"Obra Los Trapenses"}',
                 'Fallecimiento de un trabajador de la obra por causa natural. Contención grupal para la cuadrilla y la jefatura.',
                 now() - interval '40 days', now() - interval '39 days', now() - interval '40 days' + interval '5 hours', $3,
                 now() - interval '38 days', current_date - 10, current_date - 10, 0, 'INCLUIDA_RETAINER', 'Incluida en el retainer (1 de 2).')`,
        [org.id, retainer.id, psicologo]);
      console.log(`Instituciones de práctica: empresa creada (${e.name}), bolsa N° ${bag.public_number}.`);
    });

    // ------------------------------------------------------------ Sostenedor (paso 4)
    if (await one(`SELECT 1 FROM platform.organizations WHERE access_slug = $1`, [SOSTENEDOR.slug])) {
      console.log("Instituciones de práctica: el sostenedor ya existe.");
    } else await asAdmin(async () => {
      const f = SOSTENEDOR;
      const daysFrom = (d) => { const t = new Date(); t.setDate(t.getDate() + d); return t.toISOString().slice(0, 10); };
      const org = await one(`INSERT INTO platform.organizations (kind, name, access_slug) VALUES ('COMPANY', $1, $2) RETURNING id`, [f.name, f.slug]);
      await orgUser(f.director.local, f.director.name, "ORG_CLIENT_ADMIN", org.id);
      // Colegio Los Aromos pasa a depender de la fundación; se agrega un segundo colegio.
      await db.query(`UPDATE platform.organizations SET parent_org_id = $1 WHERE access_slug = $2`, [org.id, COLEGIO.slug]);
      const vv = f.school;
      const vvOrg = await one(`INSERT INTO platform.organizations (kind, name, access_slug, parent_org_id) VALUES ('SCHOOL', $1, $2, $3) RETURNING id`, [vv.name, vv.slug, org.id]);
      const vvSchool = await one(
        `INSERT INTO education.schools (organization_id, rbd, student_count, segment, sep_funded) VALUES ($1, $2, $3, 'STANDARD', $4) RETURNING id`,
        [vvOrg.id, vv.rbd, vv.students, vv.sep]);
      const year = new Date().getFullYear();
      for (const [course, cycle, n, ok, vul, sym, tro, intl] of vv.screening) {
        await db.query(
          `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health, vulnerable, symptomatic_but_content, troubled, internalizing_flags, entered_by)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [vvSchool.id, year, course, cycle, n, ok, vul, sym, tro, intl, admin.id]);
      }
      await db.query(`SELECT education.issue_school_referral($1, NULL)`, [vvSchool.id]);
      // Trabajadores de la fundación: encuesta IDOK-42 cerrada, bolsa y retainer de crisis.
      const items = (await db.query(`SELECT code, block, reversed, collaborators_only FROM org_anonymous.idok_items ORDER BY code`)).rows;
      const rnd = seeded(99);
      const r = await one(
        `SELECT * FROM org_anonymous.create_idok_campaign($1, $2, $3::date, $4::date, false, $5::text[], $6, $7::jsonb, 'PROVISIONAL')`,
        [org.id, f.campaign.title, daysFrom(-25), daysFrom(0), f.campaign.units.map((u) => u[0]), IDOK_VERSION, JSON.stringify(IDOK_THRESHOLDS)]);
      const units = (await db.query(`SELECT id, label FROM org_anonymous.idok_units WHERE campaign_id = $1`, [r.campaign_id])).rows;
      for (const [label, type, n, level] of f.campaign.units) {
        const unit = units.find((u) => u.label === label);
        for (let i = 0; i < n; i++) {
          await db.query(`SELECT org_anonymous.submit_idok($1, $2, $3, $4::jsonb)`, [r.qr_token, unit.id, type, JSON.stringify(idokAnswers(items, type, level, rnd))]);
        }
      }
      await db.query(`UPDATE org_anonymous.idok_campaigns SET closes_on = $2::date WHERE id = $1`, [r.campaign_id, daysFrom(-1)]);
      const bag = await one(
        `INSERT INTO org_anonymous.pae_bags (client_ref, kind, composition, credits_total, valid_from, valid_until)
         VALUES ($1, 'INSTITUTIONAL', $2::jsonb, 1, $3::date, $4::date) RETURNING id`,
        [org.id, JSON.stringify(f.bag.composition), daysFrom(-40), daysFrom(320)]);
      for (const [kind, n] of Object.entries(f.bag.used)) {
        for (let i = 0; i < n; i++) {
          await db.query(`INSERT INTO org_anonymous.pae_consumptions (bag_id, service_kind, executed_on) VALUES ($1, $2, $3::date)`, [bag.id, kind, daysFrom(-35 + i * 5)]);
        }
      }
      await db.query(
        `INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until, fee_uf, included_interventions)
         VALUES ($1, $2::date, $3::date, 25, 2)`, [org.id, daysFrom(-30), daysFrom(335)]);
      console.log(`Instituciones de práctica: sostenedor creado (${f.name}) con 2 colegios.`);
    });

    // ------------------------------------------------------------ Retorno de estado (paso 3)
    // Corre en cada build: agrega solo lo que falte, aunque las instituciones ya existieran.
    await asAdmin(async () => {
      const schoolOrg = (await one(`SELECT id FROM platform.organizations WHERE access_slug = $1`, [COLEGIO.slug]))?.id;
      const companyOrg = (await one(`SELECT id FROM platform.organizations WHERE access_slug = $1`, [EMPRESA.slug]))?.id;
      if (!schoolOrg || !companyOrg) return;
      const userOf = async (local) => (await one(`SELECT id FROM platform.users WHERE email = $1`, [`${local}@${DOMAIN}`]))?.id;
      // Felipe Araya (caso de alta) llegó por el enlace de convenio de la empresa.
      const felipe = await patientByRut("10.987.654-3");
      if (felipe) {
        await db.query(
          `UPDATE clinical_core.triage_sessions SET origin_org_id = $2, entry_channel = 'CONVENIO_INSTITUCION'
            WHERE patient_id = $1 AND origin_org_id IS NULL`, [felipe, companyOrg]);
      }
      const shares = [
        // Martina: la madre autoriza al colegio (estado esperado: en atención).
        { patient: await patientByRut("23.456.789-0"), org: schoolOrg, by: await userOf("apoderada-castillo"), role: "GUARDIAN" },
        // Ignacio: autoriza a la empresa (en atención).
        { patient: await patientByRut("14.567.890-1"), org: companyOrg, by: await userOf("caso-mejora"), role: "PATIENT" },
        // Felipe: autoriza a la empresa (alta).
        { patient: felipe, org: companyOrg, by: await userOf("caso-alta"), role: "PATIENT" },
      ];
      let added = 0;
      for (const x of shares) {
        if (!x.patient || !x.by) continue;
        const r = await db.query(
          `INSERT INTO clinical_core.institution_status_shares (patient_id, org_id, granted_by, signer_role, granted_at)
           SELECT $1, $2, $3, $4, now() - interval '6 days'
            WHERE NOT EXISTS (SELECT 1 FROM clinical_core.institution_status_shares WHERE patient_id = $1 AND org_id = $2)`,
          [x.patient, x.org, x.by, x.role]);
        added += r.rowCount ?? 0;
      }
      if (added) console.log(`Instituciones de práctica: ${added} autorizaciones de retorno de estado.`);
    });
  } finally {
    await db.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => console.warn(`Instituciones de práctica omitidas: ${e instanceof Error ? e.message : e}`));
}
