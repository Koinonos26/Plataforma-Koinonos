/**
 * Pruebas de la migración 1500: puerta de entrada por institución.
 *  - El enlace público solo resuelve instituciones activas.
 *  - El triaje guarda el origen; una institución inactiva se descarta y un
 *    código Fast-Track canjeado marca al colegio emisor.
 *  - Solo el equipo tratante ve por dónde llegó el paciente; la institución no.
 *  - Cada administrador ve solo los enlaces de su institución.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Puerta de entrada por institución (migración 1500)", () => {
  let h: Harness;
  let app: pg.Client;
  const id = {} as Record<"company" | "inactive" | "schoolOrg" | "school" | "hr" | "coord" | "psyUser" | "outsiderUser" | "patient" | "admin", string>;
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;

  async function newUser(role: string, orgId: string | null) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, 'x', now()) RETURNING id", [`${randomUUID()}@k.cl`]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)", [u.id, role, orgId]);
    return u.id;
  }
  async function triage(origin: string | null, code: string | null = null, channel = "LIBRE") {
    const t = randomUUID();
    await asUser(app, { role: "PATIENT" }, (c) => c.query(
      `INSERT INTO clinical_core.triage_sessions (id, anonymous_token, consultant_type, school_referral_code, entry_channel, origin_org_id, answers_enc,
         outcome, light, recommended_plans, blocked_plans, engine_version)
       VALUES ($1, $2, 'ADULT', $3, $4, $5, '\\x00', 'STANDARD', 'YELLOW', '{}', '{}', 'test')`,
      [t, randomUUID(), code, channel, origin]));
    return (await one<{ origin_org_id: string | null; school_referral_code: string | null }>(
      "SELECT origin_org_id, school_referral_code FROM clinical_core.triage_sessions WHERE id = $1", [t]));
  }

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    id.company = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name, access_slug) VALUES ('COMPANY', 'Empresa Uno', 'empresa-uno') RETURNING id")).id;
    id.inactive = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name, access_slug, is_active) VALUES ('COMPANY', 'Empresa Cerrada', 'empresa-cerrada', false) RETURNING id")).id;
    id.schoolOrg = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name, access_slug) VALUES ('SCHOOL', 'Colegio Uno', 'colegio-uno') RETURNING id")).id;
    id.school = (await one<{ id: string }>("INSERT INTO education.schools (organization_id, rbd, student_count, segment) VALUES ($1, '12345', 400, 'STANDARD') RETURNING id", [id.schoolOrg])).id;
    id.hr = await newUser("ORG_CLIENT_ADMIN", id.company);
    id.coord = await newUser("SCHOOL_COORD", id.schoolOrg);
    id.admin = await newUser("ADMIN", null);
    id.psyUser = await newUser("PSYCHOLOGIST", null);
    id.outsiderUser = await newUser("PSYCHOLOGIST", null);
    const psy = (await one<{ id: string }>("INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [id.psyUser])).id;
    await one("INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [id.outsiderUser]);
    id.patient = (await one<{ id: string }>(
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', repeat('8', 64), '\\x00', '1985-02-02', 'FONASA', now()) RETURNING id`)).id;
    await h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true)", [id.patient, psy]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  it("el enlace público resuelve solo instituciones activas, sin sesión", async () => {
    const ok = await asUser(app, { role: "" }, (c) => c.query("SELECT name, kind FROM platform.public_org_by_slug('Empresa-Uno ')"));
    expect(ok.rows).toEqual([{ name: "Empresa Uno", kind: "COMPANY" }]);
    const off = await asUser(app, { role: "" }, (c) => c.query("SELECT * FROM platform.public_org_by_slug('empresa-cerrada')"));
    expect(off.rowCount).toBe(0);
  });

  it("el triaje guarda el origen y descarta una institución inactiva", async () => {
    expect((await triage(id.company, null, "CONVENIO_INSTITUCION")).origin_org_id).toBe(id.company);
    expect((await triage(id.inactive)).origin_org_id).toBeNull();
  });

  it("un código Fast-Track canjeado marca como origen al colegio emisor", async () => {
    const code = (await asUser(app, { userId: id.coord, role: "SCHOOL_COORD" }, (c) =>
      c.query("SELECT education.issue_school_referral($1) AS code", [id.school]))).rows[0].code as string;
    const t = await triage(id.company, code);
    expect(t.school_referral_code).toBe(code);
    expect(t.origin_org_id).toBe(id.schoolOrg);
  });

  it("solo el equipo tratante ve por dónde llegó el paciente", async () => {
    await h.admin.query("UPDATE clinical_core.triage_sessions SET patient_id = $1 WHERE origin_org_id = $2", [id.patient, id.company]);
    await h.admin.query(
      "INSERT INTO clinical_core.rtw_cases (patient_id, employer_org_id, lead_practitioner_id, started_on, employer_share_consent) SELECT $1, $2, id, current_date, true FROM clinical_core.practitioners WHERE user_id = $3",
      [id.patient, id.company, id.psyUser]);
    const rows = await asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query("SELECT source, org_name, detail FROM clinical_core.patient_origins($1) ORDER BY source", [id.patient]));
    expect(rows.rows).toEqual([
      { source: "CONVENIO", org_name: "Empresa Uno", detail: "CONVENIO_INSTITUCION" },
      { source: "RETORNO_TRABAJO", org_name: "Empresa Uno", detail: "CON_CONSENTIMIENTO:OPEN" },
    ]);
    await expect(asUser(app, { userId: id.outsiderUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query("SELECT * FROM clinical_core.patient_origins($1)", [id.patient]))).rejects.toThrow(/ORIGIN_FORBIDDEN/);
    await expect(asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT * FROM clinical_core.patient_origins($1)", [id.patient]))).rejects.toThrow(/ORIGIN_FORBIDDEN/);
    const hrSees = await asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT count(*)::int AS n FROM clinical_core.triage_sessions"));
    expect(hrSees.rows[0].n).toBe(0);
  });

  it("cada administrador ve solo el enlace de su institución", async () => {
    const hr = await asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) => c.query("SELECT access_slug FROM platform.my_org_links()"));
    expect(hr.rows.map((r) => r.access_slug)).toEqual(["empresa-uno"]);
    const coord = await asUser(app, { userId: id.coord, role: "SCHOOL_COORD" }, (c) => c.query("SELECT access_slug FROM platform.my_org_links()"));
    expect(coord.rows.map((r) => r.access_slug)).toEqual(["colegio-uno"]);
    const admin = await asUser(app, { userId: id.admin, role: "ADMIN" }, (c) => c.query("SELECT access_slug FROM platform.my_org_links()"));
    expect(admin.rows.map((r) => r.access_slug).sort()).toEqual(["colegio-uno", "empresa-uno"]);
  });
});
