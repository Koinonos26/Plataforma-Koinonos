/**
 * Pruebas de la migración 1600: retorno de estado a la institución.
 *  - Solo el paciente adulto o el representante del menor autoriza, y solo a
 *    una institución por la que llegó.
 *  - La institución ve nombre (cifrado) y uno de tres estados; sin
 *    autorización vigente no ve a nadie.
 *  - Otra institución, un clínico o un paciente ajeno no pueden consultar.
 *  - Autorizar, retirar y consultar queda en la bitácora.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Retorno de estado a la institución (migración 1600)", () => {
  let h: Harness;
  let app: pg.Client;
  const id = {} as Record<
    "company" | "otherCompany" | "schoolOrg" | "hr" | "otherHr" | "coord" | "psyUser" | "psy" |
    "adultUser" | "adult" | "guardianUser" | "minor" | "strangerUser",
    string
  >;
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;

  async function newUser(role: string, orgId: string | null) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, 'x', now()) RETURNING id", [`${randomUUID()}@k.cl`]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)", [u.id, role, orgId]);
    return u.id;
  }
  async function newPatient(userId: string | null, birth: string, digit: string) {
    return (await one<{ id: string }>(
      `INSERT INTO clinical_core.patients (user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ($1, '\\x00', repeat($2, 64), '\\x00', $3, 'FONASA', now()) RETURNING id`, [userId, digit, birth])).id;
  }
  async function appointment(patient: string, status: string, daysFromNow: number, n: number) {
    // Sin triggers: estas pruebas no tratan del consentimiento informado.
    await h.admin.query("SET session_replication_role = replica");
    await h.admin.query(
      `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, service_kind, modality, session_number, starts_at, ends_at, status)
       VALUES ($1, $2, 'PSYCHOTHERAPY', 'ONLINE', $3, now() + make_interval(days => $4), now() + make_interval(days => $4) + interval '45 minutes', $5)`,
      [patient, id.psy, n, daysFromNow, status]);
    await h.admin.query("SET session_replication_role = origin");
  }
  const share = (userId: string, role: string, patient: string, org: string, on: boolean) =>
    asUser(app, { userId, role }, (c) => c.query("SELECT clinical_core.set_status_share($1, $2, $3)", [patient, org, on]));
  const view = (userId: string, role: string, org: string) =>
    asUser(app, { userId, role }, (c) => c.query("SELECT patient_id, status FROM clinical_core.institution_status_view($1) ORDER BY status", [org]));

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    id.company = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name) VALUES ('COMPANY', 'Empresa Uno') RETURNING id")).id;
    id.otherCompany = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name) VALUES ('COMPANY', 'Empresa Dos') RETURNING id")).id;
    id.schoolOrg = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name) VALUES ('SCHOOL', 'Colegio Uno') RETURNING id")).id;
    id.hr = await newUser("ORG_CLIENT_ADMIN", id.company);
    id.otherHr = await newUser("ORG_CLIENT_ADMIN", id.otherCompany);
    id.coord = await newUser("SCHOOL_COORD", id.schoolOrg);
    id.psyUser = await newUser("PSYCHOLOGIST", null);
    id.psy = (await one<{ id: string }>("INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [id.psyUser])).id;
    id.adultUser = await newUser("PATIENT", null);
    id.strangerUser = await newUser("PATIENT", null);
    id.guardianUser = await newUser("GUARDIAN", null);
    id.adult = await newPatient(id.adultUser, "1985-02-02", "a");
    id.minor = await newPatient(null, "2011-05-05", "b");
    await h.admin.query(
      "INSERT INTO clinical_core.legal_representatives (patient_id, user_id, rut_enc, rut_hash, full_name_enc, relationship) VALUES ($1, $2, '\\x00', repeat('c', 64), '\\x00', 'Madre')",
      [id.minor, id.guardianUser]);
    // El adulto llegó por la empresa (convenio de la ficha); el menor, por el colegio (triaje).
    await h.admin.query("UPDATE clinical_core.patients SET convenio_org_id = $2 WHERE id = $1", [id.adult, id.company]);
    await h.admin.query(
      `INSERT INTO clinical_core.triage_sessions (anonymous_token, patient_id, consultant_type, entry_channel, origin_org_id, answers_enc,
         outcome, light, recommended_plans, blocked_plans, engine_version)
       VALUES ($1, $2, 'MINOR_UNDER_18', 'COLEGIO_ADVENTISTA', $3, '\\x00', 'STANDARD', 'YELLOW', '{}', '{}', 'test')`,
      [randomUUID(), id.minor, id.schoolOrg]);
    await h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true)", [id.adult, id.psy]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  it("el paciente ve solo las instituciones por las que llegó, sin autorizar por defecto", async () => {
    const r = await asUser(app, { userId: id.adultUser, role: "PATIENT" }, (c) =>
      c.query("SELECT org_name, shared FROM clinical_core.my_status_shares($1)", [id.adult]));
    expect(r.rows).toEqual([{ org_name: "Empresa Uno", shared: false }]);
    await expect(asUser(app, { userId: id.strangerUser, role: "PATIENT" }, (c) =>
      c.query("SELECT * FROM clinical_core.my_status_shares($1)", [id.adult]))).rejects.toThrow(/STATUS_SHARE_FORBIDDEN/);
  });

  it("sin autorización la institución no ve a nadie", async () => {
    await appointment(id.adult, "SCHEDULED", 3, 1);
    expect((await view(id.hr, "ORG_CLIENT_ADMIN", id.company)).rowCount).toBe(0);
  });

  it("solo se autoriza a una institución vinculada y solo el propio paciente o su representante", async () => {
    await expect(share(id.adultUser, "PATIENT", id.adult, id.otherCompany, true)).rejects.toThrow(/STATUS_SHARE_ORG_NOT_LINKED/);
    await expect(share(id.strangerUser, "PATIENT", id.adult, id.company, true)).rejects.toThrow(/STATUS_SHARE_FORBIDDEN/);
    await expect(share(id.hr, "ORG_CLIENT_ADMIN", id.adult, id.company, true)).rejects.toThrow(/STATUS_SHARE_FORBIDDEN/);
    await expect(share(id.psyUser, "PSYCHOLOGIST", id.adult, id.company, true)).rejects.toThrow(/STATUS_SHARE_FORBIDDEN/);
    await share(id.adultUser, "PATIENT", id.adult, id.company, true);
    await share(id.adultUser, "PATIENT", id.adult, id.company, true); // idempotente
    const n = await one<{ n: number }>("SELECT count(*)::int AS n FROM clinical_core.institution_status_shares WHERE patient_id = $1", [id.adult]);
    expect(n.n).toBe(1);
  });

  it("la institución ve los tres estados en orden: hora agendada, en atención, alta", async () => {
    expect((await view(id.hr, "ORG_CLIENT_ADMIN", id.company)).rows).toEqual([{ patient_id: id.adult, status: "HORA_AGENDADA" }]);
    await appointment(id.adult, "COMPLETED", -7, 2);
    expect((await view(id.hr, "ORG_CLIENT_ADMIN", id.company)).rows[0].status).toBe("EN_ATENCION");
    // Alta: episodio cerrado, sin horas futuras.
    await h.admin.query("UPDATE clinical_core.appointments SET status = 'CANCELLED_BY_PATIENT' WHERE patient_id = $1 AND status = 'SCHEDULED'", [id.adult]);
    await h.admin.query(
      "INSERT INTO clinical_core.care_episodes (patient_id, opened_by, reason_enc, status, opened_at, closed_at) VALUES ($1, $2, '\\x00', 'CLOSED', now() - interval '60 days', now())",
      [id.adult, id.psy]);
    expect((await view(id.hr, "ORG_CLIENT_ADMIN", id.company)).rows[0].status).toBe("ALTA");
  });

  it("la vista no expone nada clínico y otra institución o un clínico no pueden consultarla", async () => {
    const cols = await asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT * FROM clinical_core.institution_status_view($1)", [id.company]));
    expect(cols.fields.map((f) => f.name)).toEqual(["share_id", "patient_id", "full_name_enc", "status", "granted_at"]);
    await expect(view(id.otherHr, "ORG_CLIENT_ADMIN", id.company)).rejects.toThrow(/STATUS_VIEW_FORBIDDEN/);
    await expect(view(id.coord, "SCHOOL_COORD", id.company)).rejects.toThrow(/STATUS_VIEW_FORBIDDEN/);
    await expect(view(id.psyUser, "PSYCHOLOGIST", id.company)).rejects.toThrow(/STATUS_VIEW_FORBIDDEN/);
    const direct = await asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT count(*)::int AS n FROM clinical_core.institution_status_shares").then((r) => r.rows[0].n).catch(() => "denied"));
    expect(direct).toBe("denied");
  });

  it("el representante autoriza al colegio por el menor; retirar la autorización lo oculta", async () => {
    await appointment(id.minor, "SCHEDULED", 5, 1);
    await expect(share(id.adultUser, "PATIENT", id.minor, id.schoolOrg, true)).rejects.toThrow(/STATUS_SHARE_FORBIDDEN/);
    await share(id.guardianUser, "GUARDIAN", id.minor, id.schoolOrg, true);
    const seen = await view(id.coord, "SCHOOL_COORD", id.schoolOrg);
    expect(seen.rows).toEqual([{ patient_id: id.minor, status: "HORA_AGENDADA" }]);
    const signer = await one<{ signer_role: string }>("SELECT signer_role FROM clinical_core.institution_status_shares WHERE patient_id = $1", [id.minor]);
    expect(signer.signer_role).toBe("GUARDIAN");
    await share(id.guardianUser, "GUARDIAN", id.minor, id.schoolOrg, false);
    expect((await view(id.coord, "SCHOOL_COORD", id.schoolOrg)).rowCount).toBe(0);
  });

  it("el equipo tratante ve a quién se informa; autorizar, retirar y consultar queda auditado", async () => {
    const t = await asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query("SELECT org_name, signer_role FROM clinical_core.patient_status_shares($1)", [id.adult]));
    expect(t.rows).toEqual([{ org_name: "Empresa Uno", signer_role: "PATIENT" }]);
    await expect(asUser(app, { userId: id.hr, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT * FROM clinical_core.patient_status_shares($1)", [id.adult]))).rejects.toThrow(/ORIGIN_FORBIDDEN/);
    const audit = await h.admin.query(
      "SELECT action, count(*)::int AS n FROM audit_core.audit_logs WHERE action LIKE 'STATUS_SHARE_%' GROUP BY action ORDER BY action");
    const by = Object.fromEntries(audit.rows.map((r) => [r.action, r.n]));
    expect(by.STATUS_SHARE_GRANTED).toBe(2);
    expect(by.STATUS_SHARE_REVOKED).toBe(1);
    expect(by.STATUS_SHARE_VIEWED).toBeGreaterThanOrEqual(5);
  });
});
