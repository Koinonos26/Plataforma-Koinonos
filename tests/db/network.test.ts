/**
 * Pruebas de la migración 1700: panel de institución dual (sostenedor).
 *  - Solo ADMIN o la administración del sostenedor ve el panel.
 *  - El tamizaje se informa por colegio solo con 5 o más respuestas.
 *  - La jerarquía es de un nivel.
 *  - El panel no expone estudiantes ni textos de protocolos.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Panel de institución dual (migración 1700)", () => {
  let h: Harness;
  let app: pg.Client;
  const id = {} as Record<"net" | "otherNet" | "orgA" | "orgB" | "schoolA" | "schoolB" | "director" | "otherDirector" | "coord" | "admin", string>;
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;
  async function newUser(role: string, orgId: string | null) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, 'x', now()) RETURNING id", [`${randomUUID()}@k.cl`]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)", [u.id, role, orgId]);
    return u.id;
  }
  async function school(name: string, parent: string, rbd: string) {
    const org = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name, parent_org_id) VALUES ('SCHOOL', $1, $2) RETURNING id", [name, parent])).id;
    const s = (await one<{ id: string }>("INSERT INTO education.schools (organization_id, rbd, student_count, segment) VALUES ($1, $2, 300, 'STANDARD') RETURNING id", [org, rbd])).id;
    return [org, s] as const;
  }
  const screening = (school: string, course: string, n: number, troubled: number) => h.admin.query(
    `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health, vulnerable, symptomatic_but_content, troubled, internalizing_flags, entered_by)
     VALUES ($1, 2026, 1, $2, 'MEDIA', $3::int, $3::int - $4::int, 0, 0, $4::int, 0, $5)`, [school, course, n, troubled, id.admin]);

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    id.net = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name) VALUES ('COMPANY', 'Fundación Uno') RETURNING id")).id;
    id.otherNet = (await one<{ id: string }>("INSERT INTO platform.organizations (kind, name) VALUES ('COMPANY', 'Fundación Dos') RETURNING id")).id;
    id.admin = await newUser("ADMIN", null);
    [id.orgA, id.schoolA] = await school("Colegio A", id.net, "11111");
    [id.orgB, id.schoolB] = await school("Colegio B", id.net, "22222");
    await school("Colegio C", id.otherNet, "33333");
    id.director = await newUser("ORG_CLIENT_ADMIN", id.net);
    id.otherDirector = await newUser("ORG_CLIENT_ADMIN", id.otherNet);
    id.coord = await newUser("SCHOOL_COORD", id.orgA);
    await screening(id.schoolA, "1.° medio A", 20, 4);
    await screening(id.schoolA, "2.° medio A", 2, 1);
    await screening(id.schoolB, "1.° medio A", 3, 1);
    await h.admin.query(
      `INSERT INTO education.protocol_cases (school_id, protocol, student_ref, course_label, summary, due_24h_at, due_48h_at, due_10d_at)
       VALUES ($1, 'DIGITAL_VIOLENCE', 'EST-1', '1.° medio A', 'Texto reservado del caso', now(), now(), now())`, [id.schoolA]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  it("cada administración ve solo su sostenedor; ADMIN ve todos", async () => {
    const d = await asUser(app, { userId: id.director, role: "ORG_CLIENT_ADMIN" }, (c) => c.query("SELECT name, schools FROM platform.my_networks()"));
    expect(d.rows).toEqual([{ name: "Fundación Uno", schools: 2 }]);
    const a = await asUser(app, { userId: id.admin, role: "ADMIN" }, (c) => c.query("SELECT name FROM platform.my_networks()"));
    expect(a.rows.map((r) => r.name)).toEqual(["Fundación Dos", "Fundación Uno"]);
    const c = await asUser(app, { userId: id.coord, role: "SCHOOL_COORD" }, (c) => c.query("SELECT * FROM platform.my_networks()"));
    expect(c.rowCount).toBe(0);
  });

  it("solo la administración del sostenedor consulta sus colegios", async () => {
    await expect(asUser(app, { userId: id.otherDirector, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT * FROM education.network_schools($1)", [id.net]))).rejects.toThrow(/NETWORK_FORBIDDEN/);
    await expect(asUser(app, { userId: id.coord, role: "SCHOOL_COORD" }, (c) =>
      c.query("SELECT * FROM education.network_schools($1)", [id.net]))).rejects.toThrow(/NETWORK_FORBIDDEN/);
  });

  it("el tamizaje se suma por colegio y se omite con menos de 5 respuestas", async () => {
    const r = await asUser(app, { userId: id.director, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT name, screening_year, respondents, troubled, protocols_open FROM education.network_schools($1)", [id.net]));
    expect(r.rows).toEqual([
      { name: "Colegio A", screening_year: 2026, respondents: 22, troubled: 5, protocols_open: 1 },
      { name: "Colegio B", screening_year: 2026, respondents: null, troubled: null, protocols_open: 0 },
    ]);
  });

  it("no expone estudiantes, cursos ni textos de protocolos", async () => {
    const r = await asUser(app, { userId: id.director, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT * FROM education.network_schools($1)", [id.net]));
    const text = JSON.stringify(r.rows);
    expect(text).not.toMatch(/EST-1|medio|reservado/);
    const direct = await asUser(app, { userId: id.director, role: "ORG_CLIENT_ADMIN" }, (c) =>
      c.query("SELECT count(*)::int AS n FROM education.protocol_cases"));
    expect(direct.rows[0].n).toBe(0);
  });

  it("la jerarquía es de un solo nivel", async () => {
    await expect(h.admin.query("UPDATE platform.organizations SET parent_org_id = $1 WHERE id = $2", [id.otherNet, id.net]))
      .rejects.toThrow(/ORG_PARENT_ONE_LEVEL/);
    await expect(h.admin.query("UPDATE platform.organizations SET parent_org_id = id WHERE id = $1", [id.net])).rejects.toThrow();
  });
});
