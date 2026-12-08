/**
 * Pruebas de la migración 0800: Ola 1.
 *  - Horas hábiles con feriados chilenos (SLA de crisis).
 *  - CRAFT: cupo, consentimiento, asistencia e indicador de ingreso a tratamiento.
 *  - Retorno al Trabajo: 11 hitos, orden, consentimiento para tripartitas,
 *    vista del empleador sin identidad y resumen de facturación.
 *  - Crisis y Duelo: retainer con 2 contenciones incluidas, 60 UF por evento
 *    complejo, SLA de 24 horas hábiles e incidente si vence.
 *  - Contratos institucionales: Combo exige RTW y retainer.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Ola 1 (migración 0800)", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  const id = {} as Record<"psyUser" | "psy" | "otherPsyUser" | "dirUser" | "admin" | "finance" | "orgAdmin" | "otherOrgAdmin" | "org" | "otherOrg", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    return (await c.query(sql, params)).rows[0] as T;
  }
  const psy = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, fn);
  const otherPsy = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.otherPsyUser, role: "PSYCHOLOGIST" }, fn);
  const admin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.admin, role: "ADMIN" }, fn);
  const finance = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.finance, role: "FINANCE" }, fn);
  const orgAdmin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.orgAdmin, role: "ORG_CLIENT_ADMIN" }, fn);
  const otherOrgAdmin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.otherOrgAdmin, role: "ORG_CLIENT_ADMIN" }, fn);
  const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);

  async function newUser(name: string, role: string, orgId: string | null = null): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, updated_at) VALUES ($1, $2, '+56911112222', now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)`, [u.id, role, orgId]);
    return u.id;
  }
  async function newPractitioner(userId: string, profession = "PSICOLOGIA") {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties)
       VALUES ($1, $2, now(), $3, '{}') RETURNING id`, [userId, `RNPI-${userId.slice(0, 6)}`, profession])).id;
  }
  async function newPatient(consent = true) {
    const p = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', '1980-01-01', 'FONASA', now()) RETURNING id`)).id;
    if (consent) {
      const tpl = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.consent_templates WHERE version LIKE 'adulto%' LIMIT 1")).id;
      const cid = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash) VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p, tpl])).id;
      await h.admin.query(`UPDATE clinical_core.consents SET status='SIGNED', otp_hash=repeat('f',64), signer_ip='200.1.1.1' WHERE id=$1`, [cid]);
    }
    return p;
  }
  const careTeam = (patient: string, practitioner: string) =>
    h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true)", [patient, practitioner]);

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    id.org = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('UNIVERSITY', 'Universidad de prueba') RETURNING id`)).id;
    id.otherOrg = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('CLINIC', 'Clínica de prueba') RETURNING id`)).id;
    id.psyUser = await newUser("Psicóloga Líder", "PSYCHOLOGIST");
    id.psy = await newPractitioner(id.psyUser);
    id.otherPsyUser = await newUser("Otro Psicólogo", "PSYCHOLOGIST");
    await newPractitioner(id.otherPsyUser);
    id.dirUser = await newUser("Dirección Médica", "MEDICAL_DIRECTOR");
    id.admin = await newUser("Equipo Koinonos", "ADMIN");
    id.finance = await newUser("Finanzas", "FINANCE");
    id.orgAdmin = await newUser("RR.HH. Universidad", "ORG_CLIENT_ADMIN", id.org);
    id.otherOrgAdmin = await newUser("RR.HH. Clínica", "ORG_CLIENT_ADMIN", id.otherOrg);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ------------------------------------------------------- horas hábiles */

  it("24 horas hábiles saltan fines de semana y feriados", async () => {
    const at = async (from: string) => (await one<{ t: string }>(h.admin,
      `SELECT to_char(platform.add_business_hours($1::timestamptz, 24) AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD HH24:MI') t`, [from])).t;
    expect(await at("2027-03-17 10:00 America/Santiago")).toBe("2027-03-18 10:00"); // miércoles → jueves
    expect(await at("2027-03-19 15:00 America/Santiago")).toBe("2027-03-22 15:00"); // viernes → lunes
    expect(await at("2027-03-25 10:00 America/Santiago")).toBe("2027-03-29 10:00"); // Viernes Santo
    expect(await at("2027-03-27 11:00 America/Santiago")).toBe("2027-03-30 00:00"); // pedido en feriado: corre desde el lunes
    expect(await at("2026-12-07 20:00 America/Santiago")).toBe("2026-12-09 20:00"); // 8 de diciembre
    expect((await one<{ b: boolean }>(h.admin, "SELECT platform.is_business_day('2027-08-20') b")).b).toBe(true); // feriado regional
  });

  /* --------------------------------------------------------------- CRAFT */

  describe("CRAFT", () => {
    let group: string;
    const patients: string[] = [];

    beforeAll(async () => {
      group = (await psy((c) => one<{ id: string }>(c,
        `INSERT INTO clinical_core.craft_groups (title, facilitator_id, starts_on, sessions_planned, capacity)
         VALUES ('CRAFT Familias · Otoño', $1, current_date, 12, 4) RETURNING id`, [id.psy]))).id;
      for (let i = 0; i < 5; i++) patients.push(await newPatient());
    });

    it("solo el facilitador inscribe; exige consentimiento y respeta el cupo", async () => {
      await expect(otherPsy((c) => c.query("SELECT clinical_core.craft_enroll($1, $2, 'PAREJA')", [group, patients[0]]))).rejects.toThrow(/CRAFT_FORBIDDEN/);
      const noConsent = await newPatient(false);
      await expect(psy((c) => c.query("SELECT clinical_core.craft_enroll($1, $2, 'PAREJA')", [group, noConsent]))).rejects.toThrow(/CONSENT_REQUIRED/);
      for (const p of patients.slice(0, 4)) await psy((c) => c.query("SELECT clinical_core.craft_enroll($1, $2, 'MADRE_PADRE', 'TRIAJE_S6')", [group, p]));
      await expect(psy((c) => c.query("SELECT clinical_core.craft_enroll($1, $2, 'PAREJA')", [group, patients[4]]))).rejects.toThrow(/CRAFT_GROUP_FULL/);
      // El facilitador queda en el equipo de cuidado del familiar.
      const ct = await h.admin.query("SELECT 1 FROM clinical_core.care_team_members WHERE practitioner_id = $1 AND patient_id = $2", [id.psy, patients[0]]);
      expect(ct.rowCount).toBe(1);
    });

    it("registra asistencia y calcula el indicador de ingreso a tratamiento", async () => {
      const enr = (await psy((c) => c.query("SELECT id FROM clinical_core.craft_enrollments WHERE group_id = $1 ORDER BY enrolled_at", [group]))).rows.map((r) => r.id as string);
      expect(await psy((c) => one<{ n: number }>(c, "SELECT clinical_core.craft_record_session($1, 1, $2) n", [group, enr.slice(0, 3)]))).toEqual({ n: 4 });
      await psy((c) => c.query("SELECT clinical_core.craft_record_session($1, 2, $2)", [group, enr]));
      await expect(psy((c) => c.query("SELECT clinical_core.craft_record_session($1, 13, $2)", [group, enr]))).rejects.toThrow(/CRAFT_SESSION_RANGE/);
      await psy((c) => c.query("SELECT clinical_core.craft_update_enrollment($1, 'ACTIVE', (now() AT TIME ZONE 'America/Santiago')::date)", [enr[0]]));
      const s = await psy((c) => one<{ enrolled: number; sessions_held: number; attendance_pct: string; engaged: number; engagement_pct: string }>(c,
        "SELECT * FROM clinical_core.craft_group_summary($1)", [group]));
      expect(s).toMatchObject({ enrolled: 4, sessions_held: 2, engaged: 1 });
      expect(Number(s.attendance_pct)).toBe(87.5);
      expect(Number(s.engagement_pct)).toBe(25);
      expect((await h.admin.query("SELECT status FROM clinical_core.craft_groups WHERE id = $1", [group])).rows[0].status).toBe("RUNNING");
    });

    it("el familiar puede inscribirse desde el portal en un grupo con cupo", async () => {
      const userId = await newUser("Familiar", "PATIENT");
      const p = await newPatient();
      await h.admin.query("UPDATE clinical_core.patients SET user_id = $1 WHERE id = $2", [userId, p]);
      const open = await asUser(app, { userId, role: "PATIENT" }, (c) => c.query("SELECT * FROM clinical_core.craft_open_groups()"));
      expect(open.rows[0]).toMatchObject({ title: "CRAFT Familias · Otoño", seats_left: 0 });
      await expect(asUser(app, { userId, role: "PATIENT" }, (c) => c.query("SELECT clinical_core.craft_join($1, $2, 'PAREJA')", [group, p])))
        .rejects.toThrow(/CRAFT_GROUP_FULL/);
      await expect(asUser(app, { userId, role: "PATIENT" }, (c) => c.query("SELECT clinical_core.craft_join($1, $2, 'PAREJA')", [group, patients[4]])))
        .rejects.toThrow(/CRAFT_FORBIDDEN/);
    });

    it("otro clínico no ve participantes y la administración no ve inscripciones", async () => {
      expect((await otherPsy((c) => c.query("SELECT * FROM clinical_core.craft_enrollments"))).rowCount).toBe(0);
      expect((await admin((c) => c.query("SELECT * FROM clinical_core.craft_enrollments"))).rowCount).toBe(0);
      expect((await admin((c) => c.query("SELECT id FROM clinical_core.craft_groups"))).rowCount).toBe(1);
    });
  });

  /* ------------------------------------------------- Retorno al Trabajo */

  describe("Retorno al Trabajo", () => {
    let patient: string;
    let rtw: string;

    beforeAll(async () => {
      patient = await newPatient();
      await careTeam(patient, id.psy);
    });

    it("crea el caso con 11 hitos y fechas del protocolo de 8 semanas", async () => {
      await expect(otherPsy((c) => c.query(
        "INSERT INTO clinical_core.rtw_cases (patient_id, lead_practitioner_id, started_on) VALUES ($1, $2, current_date)", [patient, id.psy]))).rejects.toThrow(/row-level security/);
      rtw = (await psy((c) => one<{ id: string }>(c,
        `INSERT INTO clinical_core.rtw_cases (patient_id, employer_org_id, lead_practitioner_id, started_on)
         VALUES ($1, $2, $3, '2027-04-05') RETURNING id`, [patient, id.org, id.psy]))).id;
      const c = await one<{ ends_on: Date; price_clp: number }>(h.admin, "SELECT ends_on, price_clp FROM clinical_core.rtw_cases WHERE id = $1", [rtw]);
      expect(c.ends_on.toISOString().slice(0, 10)).toBe("2027-05-30");
      expect(c.price_clp).toBe(585_000);
      const ms = (await h.admin.query("SELECT kind, count(*)::int n FROM clinical_core.rtw_milestones WHERE case_id = $1 GROUP BY kind ORDER BY kind", [rtw])).rows;
      expect(Object.fromEntries(ms.map((r) => [r.kind, r.n]))).toEqual({ FOLLOWUP_30: 1, FOLLOWUP_60: 1, PSYCHOTHERAPY: 6, READINESS: 1, TRIPARTITE: 2 });
      await expect(psy((c) => c.query(
        "INSERT INTO clinical_core.rtw_cases (patient_id, lead_practitioner_id, started_on) VALUES ($1, $2, current_date)", [patient, id.psy]))).rejects.toThrow(/rtw_one_open_case/);
    });

    it("exige la evaluación de preparación primero y consentimiento para las tripartitas", async () => {
      const done = (kind: string, seq: number) => psy((c) => one<{ s: string }>(c, "SELECT clinical_core.rtw_complete_milestone($1, $2, $3) s", [rtw, kind, seq]));
      await expect(done("PSYCHOTHERAPY", 1)).rejects.toThrow(/RTW_READINESS_FIRST/);
      await done("READINESS", 1);
      for (let k = 1; k <= 6; k++) await done("PSYCHOTHERAPY", k);
      await expect(done("TRIPARTITE", 1)).rejects.toThrow(/RTW_EMPLOYER_CONSENT_REQUIRED/);
      await expect(done("FOLLOWUP_30", 1)).rejects.toThrow(/RTW_FOLLOWUP_EARLY/);
      // Sin consentimiento, el empleador no ve el caso.
      expect((await orgAdmin((c) => c.query("SELECT * FROM clinical_core.rtw_employer_view($1)", [id.org]))).rowCount).toBe(0);
      await psy((c) => c.query("UPDATE clinical_core.rtw_cases SET employer_share_consent = true WHERE id = $1", [rtw]));
      await done("TRIPARTITE", 1);
      expect((await done("TRIPARTITE", 2)).s).toBe("INTERVENTION_DONE");
      await done("FOLLOWUP_30", 1);
      expect((await done("FOLLOWUP_60", 1)).s).toBe("COMPLETED");
    });

    it("el empleador ve solo avance con referencia corta; Finanzas ve montos sin identidad", async () => {
      const v = (await orgAdmin((c) => c.query("SELECT * FROM clinical_core.rtw_employer_view($1)", [id.org]))).rows;
      expect(v).toHaveLength(1);
      expect(Object.keys(v[0]).sort()).toEqual(["case_ref", "core_done", "core_total", "ends_on", "followup_30_done", "followup_60_done", "next_tripartite", "started_on", "status"]);
      expect(v[0]).toMatchObject({ core_done: 9, core_total: 9, status: "COMPLETED", followup_60_done: true });
      expect(v[0].case_ref).toMatch(/^RT-[0-9A-F]{6}$/);
      await expect(otherOrgAdmin((c) => c.query("SELECT * FROM clinical_core.rtw_employer_view($1)", [id.org]))).rejects.toThrow(/RTW_FORBIDDEN/);
      expect((await orgAdmin((c) => c.query("SELECT * FROM clinical_core.rtw_cases"))).rowCount).toBe(0);
      const b = await finance((c) => one<{ cases: number; amount_clp: string }>(c, "SELECT * FROM clinical_core.rtw_billing_summary('2027-04-01', '2027-04-30')"));
      expect(b).toMatchObject({ cases: 1, amount_clp: "585000" });
    });
  });

  /* ---------------------------------------------------- Crisis y Duelo */

  describe("Crisis y Duelo", () => {
    let retainer: string;

    it("solo la administración crea retainers y no se superponen", async () => {
      retainer = (await admin((c) => one<{ id: string }>(c,
        `INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until)
         VALUES ($1, current_date - 10, current_date + 355) RETURNING id`, [id.org]))).id;
      await expect(admin((c) => c.query(
        "INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until) VALUES ($1, current_date, current_date + 30)", [id.org])))
        .rejects.toThrow(/CRISIS_RETAINER_OVERLAP/);
      await expect(orgAdmin((c) => c.query(
        "INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until) VALUES ($1, current_date + 400, current_date + 700)", [id.org])))
        .rejects.toThrow(/row-level security/);
    });

    it("2 contenciones incluidas, la tercera a 12 UF y el despliegue complejo a 60 UF", async () => {
      const req = (kind: string) => orgAdmin((c) => one<{ activation_id: string; sla_due_at: Date; billable_uf: string | null; billing_note: string }>(c,
        "SELECT * FROM clinical_core.request_crisis_activation($1, $2, 'FALLECIMIENTO', ARRAY['Campus Chillán'], 'Fallecimiento súbito de un docente en el campus.')", [id.org, kind]));
      const a1 = await req("BRIEF_CONTAINMENT");
      const a2 = await req("BRIEF_CONTAINMENT");
      const a3 = await req("BRIEF_CONTAINMENT");
      const a4 = await req("COMPLEX_DEPLOYMENT");
      expect([a1.billable_uf, a2.billable_uf, a3.billable_uf, a4.billable_uf].map((x) => (x === null ? null : Number(x)))).toEqual([0, 0, 12, 60]);
      expect(a2.billing_note).toContain("2 de 2");
      expect(a3.billing_note).toContain("12 UF");
      const due = await one<{ ok: boolean }>(h.admin, "SELECT sla_due_at = platform.add_business_hours(requested_at, 24) ok FROM clinical_core.crisis_activations WHERE id = $1", [a1.activation_id]);
      expect(due.ok).toBe(true);
      await expect(otherOrgAdmin((c) => c.query(
        "SELECT * FROM clinical_core.request_crisis_activation($1, 'BRIEF_CONTAINMENT', 'OTRO', NULL, 'Evento sin relación con esta clínica.')", [id.org]))).rejects.toThrow(/CRISIS_FORBIDDEN/);
      await expect(orgAdmin((c) => c.query(
        "SELECT * FROM clinical_core.request_crisis_activation($1, 'BRIEF_CONTAINMENT', 'OTRO', NULL, 'Afecta al funcionario 12.345.678-5 del área.')", [id.org]))).rejects.toThrow(/crisis_no_rut/);
      // Reclasificar la tercera como compleja la deja en 60 UF.
      await asUser(app, { userId: id.dirUser, role: "MEDICAL_DIRECTOR" }, (c) => c.query("SELECT clinical_core.crisis_advance($1, 'RECLASSIFY', 'COMPLEX_DEPLOYMENT')", [a3.activation_id]));
      expect(Number((await h.admin.query("SELECT billable_uf FROM clinical_core.crisis_activations WHERE id = $1", [a3.activation_id])).rows[0].billable_uf)).toBe(60);
    });

    it("primer contacto, cierre con seguimiento a 30 días e incidente por SLA vencido", async () => {
      const [a, late] = (await h.admin.query("SELECT id FROM clinical_core.crisis_activations ORDER BY requested_at, id LIMIT 2")).rows.map((r) => r.id as string);
      await expect(psy((c) => c.query("SELECT clinical_core.crisis_advance($1, 'CLOSE')", [a]))).rejects.toThrow(/CRISIS_NOT_RESPONDED/);
      await psy((c) => c.query("SELECT clinical_core.crisis_advance($1, 'RESPOND')", [a]));
      await psy((c) => c.query("SELECT clinical_core.crisis_advance($1, 'CLOSE')", [a]));
      const r = await one<{ lead: string; days: number }>(h.admin,
        "SELECT lead_practitioner_id lead, followup_due_on - (closed_at AT TIME ZONE 'America/Santiago')::date days FROM clinical_core.crisis_activations WHERE id = $1", [a]);
      expect(r).toEqual({ lead: id.psy, days: 30 });
      await expect(orgAdmin((c) => c.query("SELECT clinical_core.crisis_advance($1, 'FOLLOWUP')", [a]))).rejects.toThrow(/CRISIS_FORBIDDEN/);
      await psy((c) => c.query("SELECT clinical_core.crisis_advance($1, 'FOLLOWUP')", [a]));

      await h.admin.query("UPDATE clinical_core.crisis_activations SET sla_due_at = now() - interval '1 hour' WHERE id = $1", [late]);
      expect(await sys((c) => one<{ n: number }>(c, "SELECT clinical_core.flag_crisis_sla_breaches() n"))).toEqual({ n: 1 });
      expect(await sys((c) => one<{ n: number }>(c, "SELECT clinical_core.flag_crisis_sla_breaches() n"))).toEqual({ n: 0 });
      const inc = await h.admin.query("SELECT kind FROM platform.ops_incidents WHERE ref_id = $1", [late]);
      expect(inc.rows[0].kind).toBe("CRISIS_SLA_BREACH");
      await expect(admin((c) => c.query("SELECT clinical_core.flag_crisis_sla_breaches()"))).rejects.toThrow(/SYSTEM_ONLY/);
    });

    it("cada cliente ve solo sus activaciones", async () => {
      expect((await orgAdmin((c) => c.query("SELECT id FROM clinical_core.crisis_activations"))).rowCount).toBe(4);
      expect((await otherOrgAdmin((c) => c.query("SELECT id FROM clinical_core.crisis_activations"))).rowCount).toBe(0);
    });

    it("el Combo exige RTW y retainer", async () => {
      await expect(admin((c) => c.query(
        `INSERT INTO billing.institutional_contracts (organization_id, kind, annual_clp, valid_from, valid_until)
         VALUES ($1, 'COMBO', 15947031, current_date, current_date + 365)`, [id.org]))).rejects.toThrow(/combo_parts/);
      await admin((c) => c.query(
        `INSERT INTO billing.institutional_contracts (organization_id, kind, annual_clp, rtw_cases_included, crisis_retainer_id, bag_public_number, valid_from, valid_until)
         VALUES ($1, 'COMBO', 15947031, 8, $2, 101, current_date, current_date + 365)`, [id.org, retainer]));
      expect((await orgAdmin((c) => c.query("SELECT annual_clp FROM billing.institutional_contracts"))).rows).toEqual([{ annual_clp: 15947031 }]);
      expect((await otherOrgAdmin((c) => c.query("SELECT 1 FROM billing.institutional_contracts"))).rowCount).toBe(0);
    });
  });
});
