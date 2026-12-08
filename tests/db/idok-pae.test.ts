/**
 * Pruebas de la migración 0700: IDOK-42 por QR y bolsas anónimas (PAE pastoral
 * e institucionales).
 *  - El endpoint QR solo puede usar survey_form() y submit_idok().
 *  - Ítems exigidos según el tipo de respondente; HoL-8 solo colaboradores.
 *  - Reporte con k ≥ 5 por grupo y por bloque, fusión de unidades, fila Total.
 *  - El cliente ve el reporte solo después del cierre.
 *  - Códigos de bolsa: la base guarda solo el hash; el canje crea un plan;
 *    el consumo queda sin identidad; glosa ciega solo para Finanzas.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;
const THRESHOLDS = JSON.stringify({ cuts: [{ band: "VERDE", min: 1.0, max: 2.2 }, { band: "AMARILLO", min: 2.3, max: 3.3 }, { band: "ROJO", min: 3.4, max: 5.0 }] });

run("IDOK-42 y bolsas anónimas (migración 0700)", () => {
  let h: Harness;
  let app: pg.Client;
  let survey: pg.Client;
  const id = {} as Record<"admin" | "clientAdmin" | "otherClientAdmin" | "finance" | "client" | "otherClient" | "patientUser", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    const r = await c.query(sql, params);
    return r.rows[0] as T;
  }
  const admin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.admin, role: "ADMIN" }, fn);
  const client = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.clientAdmin, role: "ORG_CLIENT_ADMIN" }, fn);
  const otherClient = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.otherClientAdmin, role: "ORG_CLIENT_ADMIN" }, fn);
  const finance = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.finance, role: "FINANCE" }, fn);
  const patient = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.patientUser, role: "PATIENT" }, fn);

  async function newUser(name: string, role: string, orgId: string | null): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, updated_at) VALUES ($1, $2, '+56911112222', now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)`, [u.id, role, orgId]);
    return u.id;
  }

  /** Respuestas completas para un tipo de respondente con un valor fijo. */
  async function answersFor(type: string, value: number, pastoral = false): Promise<Record<string, number>> {
    const r = await h.admin.query(
      `SELECT code FROM org_anonymous.idok_items
        WHERE block IN ('BAT12','AWS12','RUMOR_KARIN')
           OR (block = 'HOL8' AND $1 = 'COLLABORATOR')
           OR (block = 'PASTORAL' AND $2 AND $1 IN ('PASTOR','PASTOR_SPOUSE'))`, [type, pastoral]);
    return Object.fromEntries(r.rows.map((x) => [x.code as string, value]));
  }

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    survey = await h.connect("survey");
    id.client = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('CHURCH_FIELD', 'Campo Sur') RETURNING id`)).id;
    id.otherClient = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('CHURCH_FIELD', 'Campo Norte') RETURNING id`)).id;
    id.admin = await newUser("Equipo Koinonos", "ADMIN", null);
    id.clientAdmin = await newUser("Secretaría Campo Sur", "ORG_CLIENT_ADMIN", id.client);
    id.otherClientAdmin = await newUser("Secretaría Campo Norte", "ORG_CLIENT_ADMIN", id.otherClient);
    id.finance = await newUser("Tesorería Koinonos", "FINANCE", null);
    id.patientUser = await newUser("Pastor Paciente", "PATIENT", null);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ------------------------------------------------------------ catálogo */

  it("el catálogo IDOK-42 trae 42 ítems con sus invertidos", async () => {
    const r = await h.admin.query("SELECT block, count(*)::int n, count(*) FILTER (WHERE reversed)::int r FROM org_anonymous.idok_items GROUP BY block ORDER BY block");
    const by = Object.fromEntries(r.rows.map((x) => [x.block, [x.n, x.r]]));
    expect(by).toEqual({ AWS12: [12, 2], BAT12: [12, 0], HOL8: [8, 0], PASTORAL: [5, 1], RUMOR_KARIN: [5, 1] });
    expect((await h.admin.query("SELECT 1 FROM org_anonymous.idok_items WHERE block = 'HOL8' AND NOT collaborators_only")).rowCount).toBe(0);
  });

  it("solo la administración modifica ítems y nadie inserta respuestas directamente", async () => {
    await expect(client((c) => c.query("UPDATE org_anonymous.idok_items SET text = 'x' WHERE code = 'BAT01'"))).rejects.toThrow();
    await expect(survey.query("SELECT * FROM org_anonymous.idok_items")).rejects.toThrow(/permission denied/);
    await expect(survey.query("SELECT * FROM org_anonymous.idok_campaigns")).rejects.toThrow(/permission denied/);
    await expect(survey.query(
      "INSERT INTO org_anonymous.idok_responses (campaign_id, unit_id, respondent_type) VALUES (gen_random_uuid(), gen_random_uuid(), 'COLLABORATOR')"))
      .rejects.toThrow(/permission denied/);
  });

  it("no hay llaves foráneas que crucen la frontera ni columnas identificatorias", async () => {
    expect((await h.admin.query("SELECT * FROM org_anonymous.isolation_violations()")).rowCount).toBe(0);
    expect((await h.admin.query("SELECT * FROM org_anonymous.forbidden_columns()")).rowCount).toBe(0);
  });

  /* -------------------------------------------------------- campaña y QR */

  describe("campaña con QR", () => {
    let campaign: string;
    let token: string;
    const units: Record<string, string> = {};

    beforeAll(async () => {
      const c = await admin((x) => one<{ campaign_id: string; qr_token: string }>(x,
        `SELECT * FROM org_anonymous.create_idok_campaign($1, 'Clima Campo Sur 2027', current_date - 1, current_date + 30, true,
           ARRAY['Tesorería','Educación','Pastoral','Secretaría'], 'v0.9-draft', $2::jsonb, 'PROVISIONAL')`, [id.client, THRESHOLDS]));
      campaign = c.campaign_id;
      token = c.qr_token;
      const form = (await survey.query("SELECT org_anonymous.survey_form($1) f", [token.toLowerCase()])).rows[0].f;
      for (const u of form.units as { id: string; label: string }[]) units[u.label] = u.id;
    });

    async function respond(unit: string, value: number, type = "COLLABORATOR") {
      await survey.query("SELECT org_anonymous.submit_idok($1, $2, $3, $4)",
        [token, unit, type, JSON.stringify(await answersFor(type, value, true))]);
    }

    it("emite un token legible y solo la administración crea campañas", async () => {
      expect(token).toMatch(/^Q-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
      await expect(client((x) => x.query(
        "SELECT * FROM org_anonymous.create_idok_campaign($1, 'x', current_date, current_date + 1, false, ARRAY['a'], 'v0.9-draft', $2::jsonb, 'PROVISIONAL')", [id.client, THRESHOLDS])))
        .rejects.toThrow(/IDOK_ADMIN_ONLY/);
    });

    it("el formulario público entrega unidades e ítems, incluido el bloque pastoral", async () => {
      const f = (await survey.query("SELECT org_anonymous.survey_form($1) f", [token])).rows[0].f;
      expect(f.isOpen).toBe(true);
      expect(f.units).toHaveLength(4);
      expect(f.items).toHaveLength(42);
      expect(f.items[0].code).toBe("BAT01");
      expect((await survey.query("SELECT org_anonymous.survey_form('Q-AAAA-AAAA-AAAA-AAAA') f")).rows[0].f).toBeNull();
    });

    it("exige los ítems del tipo de respondente y rechaza los que sobran", async () => {
      const leader = await answersFor("LEADER", 3);
      await expect(survey.query("SELECT org_anonymous.submit_idok($1, $2, 'COLLABORATOR', $3)",
        [token, units.Tesorería, JSON.stringify(leader)])).rejects.toThrow(/IDOK_MISSING_ITEMS/);
      const collab = await answersFor("COLLABORATOR", 3);
      await expect(survey.query("SELECT org_anonymous.submit_idok($1, $2, 'LEADER', $3)",
        [token, units.Tesorería, JSON.stringify(collab)])).rejects.toThrow(/IDOK_UNEXPECTED_ITEMS/);
      await expect(survey.query("SELECT org_anonymous.submit_idok($1, $2, 'LEADER', $3)",
        [token, units.Tesorería, JSON.stringify({ ...leader, BAT01: 9 })])).rejects.toThrow();
      await expect(survey.query("SELECT org_anonymous.submit_idok($1, $2, 'LEADER', $3)",
        [token, randomUUID(), JSON.stringify(leader)])).rejects.toThrow(/IDOK_UNIT_INVALID/);
    });

    it("la respuesta guarda solo la fecha, sin hora ni datos de la persona", async () => {
      await respond(units.Tesorería!, 4);
      const r = await h.admin.query("SELECT * FROM org_anonymous.idok_responses WHERE campaign_id = $1", [campaign]);
      expect(r.rowCount).toBe(1);
      const cols = Object.keys(r.rows[0]).sort();
      expect(cols).toEqual(["campaign_id", "id", "respondent_type", "submitted_on", "unit_id"]);
    });

    it("con menos de 5 respuestas el reporte es vacío", async () => {
      const r = await admin((x) => x.query("SELECT * FROM org_anonymous.idok_report($1)", [campaign]));
      expect(r.rowCount).toBe(0);
    });

    it("fusiona unidades pequeñas, suprime bloques con n < 5, invierte ítems (R) y agrega el Total", async () => {
      // Tesorería 6 colaboradores (valor 4), Educación 3 líderes (2), Pastoral 2 pastores (1).
      for (let i = 0; i < 5; i++) await respond(units.Tesorería!, 4);
      for (let i = 0; i < 3; i++) await respond(units.Educación!, 2, "LEADER");
      for (let i = 0; i < 2; i++) await respond(units.Pastoral!, 1, "PASTOR");
      const rows = (await admin((x) => x.query("SELECT * FROM org_anonymous.idok_report($1)", [campaign]))).rows as {
        group_label: string; respondents: number; block: string; block_respondents: number; mean_score: string; merged_units: number }[];
      expect([...new Set(rows.map((r) => r.group_label))]).toEqual(["Total", "Otras unidades (fusionadas)", "Tesorería"]);
      expect(rows.every((r) => r.respondents >= 5 && r.block_respondents >= 5)).toBe(true);

      // AWS: AWS01 y AWS10 invertidos. Con 4 en todo: (10·4 + 2·2)/12.
      const awsTes = rows.find((r) => r.group_label === "Tesorería" && r.block === "AWS12")!;
      expect(Number(awsTes.mean_score)).toBeCloseTo((10 * 4 + 2 * 2) / 12, 2);
      // Otras unidades: 5 personas; HoL lo respondieron 0, Pastoral 2: no se informan.
      const otras = rows.filter((r) => r.group_label === "Otras unidades (fusionadas)");
      expect(otras.map((r) => r.block).sort()).toEqual(["AWS12", "BAT12", "RUMOR_KARIN"]);
      expect(otras[0]!.merged_units).toBe(2);
      // Total: 11 personas; HoL por 6 colaboradores; Pastoral solo 2, suprimido.
      const total = rows.filter((r) => r.group_label === "Total");
      expect(total[0]!.respondents).toBe(11);
      expect(total.find((r) => r.block === "HOL8")!.block_respondents).toBe(6);
      expect(total.some((r) => r.block === "PASTORAL")).toBe(false);

      const proof = await admin((x) => one<{ compliant: boolean; min_group: number }>(x, "SELECT * FROM org_anonymous.k_anonymity_proof($1)", [campaign]));
      expect(proof.compliant).toBe(true);
      expect(proof.min_group).toBeGreaterThanOrEqual(5);
    });

    it("una unidad pequeña puede fusionarse en otra definida por la administración", async () => {
      await admin((x) => x.query("SELECT org_anonymous.set_unit_merge($1, $2)", [units.Educación, units.Tesorería]));
      const rows = (await admin((x) => x.query("SELECT DISTINCT group_label, respondents FROM org_anonymous.idok_report($1)", [campaign]))).rows;
      const tes = rows.find((r) => r.group_label === "Tesorería");
      expect(tes.respondents).toBe(9);
      expect(rows.some((r) => r.group_label === "Otras unidades (fusionadas)")).toBe(false); // Pastoral (2) queda suprimida
      await admin((x) => x.query("SELECT org_anonymous.set_unit_merge($1, NULL)", [units.Educación]));
    });

    it("rechaza k < 5", async () => {
      await expect(admin((x) => x.query("SELECT * FROM org_anonymous.idok_report($1, 3)", [campaign]))).rejects.toThrow(/menor que 5/);
    });

    it("el cliente ve su campaña, el avance total y el reporte solo después del cierre", async () => {
      const seen = await client((x) => x.query("SELECT id FROM org_anonymous.idok_campaigns"));
      expect(seen.rows.map((r) => r.id)).toEqual([campaign]);
      expect((await otherClient((x) => x.query("SELECT id FROM org_anonymous.idok_campaigns"))).rowCount).toBe(0);
      expect(await client((x) => one<{ n: number }>(x, "SELECT org_anonymous.idok_progress($1) n", [campaign]))).toEqual({ n: 11 });
      await expect(client((x) => x.query("SELECT * FROM org_anonymous.idok_report($1)", [campaign]))).rejects.toThrow(/IDOK_REPORT_AFTER_CLOSE/);
      await expect(otherClient((x) => x.query("SELECT * FROM org_anonymous.idok_report($1)", [campaign]))).rejects.toThrow(/IDOK_FORBIDDEN/);

      await h.admin.query("UPDATE org_anonymous.idok_campaigns SET opens_on = current_date - 40, closes_on = current_date - 2 WHERE id = $1", [campaign]);
      const r = await client((x) => x.query("SELECT * FROM org_anonymous.idok_report($1)", [campaign]));
      expect(r.rowCount).toBeGreaterThan(0);
    });

    it("una campaña cerrada no acepta respuestas", async () => {
      await expect(respond(units.Tesorería!, 3)).rejects.toThrow(/IDOK_CAMPAIGN_CLOSED/);
    });

    it("las respuestas anónimas son WORM", async () => {
      await expect(h.admin.query("DELETE FROM org_anonymous.idok_responses")).rejects.toThrow(/WORM/);
    });

    it("con respuestas, los ítems ya no se pueden editar", async () => {
      await expect(admin((x) => x.query("UPDATE org_anonymous.idok_items SET text = 'Otro texto' WHERE code = 'BAT01'")))
        .rejects.toThrow(/IDOK_ITEM_HAS_ANSWERS/);
    });
  });

  /* ------------------------------------------------------------- bolsas */

  describe("bolsas anónimas", () => {
    let bagNo: number;
    let codes: string[];
    let patientId: string;

    beforeAll(async () => {
      bagNo = (await admin((x) => one<{ public_number: number }>(x,
        `INSERT INTO org_anonymous.pae_bags (client_ref, kind, composition, credits_total, valid_from, valid_until)
         VALUES ($1, 'PAE_PASTORAL', '{"PSYCHOTHERAPY": 2, "PSYCHIATRY": 1}', 1, current_date - 1, current_date + 365)
         RETURNING public_number`, [id.client]))).public_number;
      patientId = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, user_id, updated_at)
         VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', '1975-03-01', 'FONASA', $1, now()) RETURNING id`,
        [id.patientUser])).id;
    });

    it("numera la bolsa desde 101 y el total sale de la composición", async () => {
      expect(bagNo).toBeGreaterThanOrEqual(101);
      const b = await one<{ credits_total: number }>(h.admin, "SELECT credits_total FROM org_anonymous.pae_bags WHERE public_number = $1", [bagNo]);
      expect(b.credits_total).toBe(3);
      await expect(admin((x) => x.query(
        `INSERT INTO org_anonymous.pae_bags (client_ref, composition, credits_total, valid_from, valid_until)
         VALUES ($1, '{"MASAJE": 3}', 3, current_date, current_date + 1)`, [id.client]))).rejects.toThrow(/BAG_COMPOSITION_KIND/);
      await expect(client((x) => x.query(
        `INSERT INTO org_anonymous.pae_bags (client_ref, composition, credits_total, valid_from, valid_until)
         VALUES ($1, '{"PSYCHOTHERAPY": 3}', 3, current_date, current_date + 1)`, [id.client]))).rejects.toThrow();
    });

    it("emite códigos independientes por audiencia y guarda solo su hash", async () => {
      await expect(admin((x) => x.query("SELECT org_anonymous.issue_bag_codes($1, 'COLLABORATOR', 2)", [bagNo]))).rejects.toThrow(/BAG_AUDIENCE_INVALID/);
      const pastors = (await admin((x) => x.query("SELECT c FROM org_anonymous.issue_bag_codes($1, 'PASTOR', 2) c", [bagNo]))).rows.map((r) => r.c as string);
      const spouses = (await admin((x) => x.query("SELECT c FROM org_anonymous.issue_bag_codes($1, 'PASTOR_SPOUSE', 1) c", [bagNo]))).rows.map((r) => r.c as string);
      codes = [...pastors, ...spouses];
      expect(new Set(codes).size).toBe(3);
      for (const c of codes) expect(c).toMatch(/^PA(-[A-HJ-NP-Z2-9]{4}){3}$/);
      const stored = await h.admin.query("SELECT code_hash FROM org_anonymous.pae_access_codes");
      expect(stored.rows.every((r) => /^[0-9a-f]{64}$/.test(r.code_hash))).toBe(true);
      expect(JSON.stringify(stored.rows)).not.toContain(codes[0]);
      await expect(admin((x) => x.query("SELECT * FROM org_anonymous.pae_access_codes"))).rejects.toThrow(/permission denied/);
    });

    it("el canje crea un plan financiado por la bolsa y el código no se reutiliza", async () => {
      const plan = await patient((x) => one<{ id: string }>(x, "SELECT clinical_core.redeem_bag_code($1, $2) id", [patientId, codes[0]!.toLowerCase()]));
      const cp = await one<{ plan_code: string; funding_source: string; funding_bag_public_no: number; net_price_clp: number }>(h.admin,
        "SELECT plan_code, funding_source, funding_bag_public_no, net_price_clp FROM clinical_core.care_plans WHERE id = $1", [plan.id]);
      expect(cp).toEqual({ plan_code: "PAE", funding_source: "PAE_BAG", funding_bag_public_no: bagNo, net_price_clp: 0 });
      await expect(patient((x) => x.query("SELECT clinical_core.redeem_bag_code($1, $2)", [patientId, codes[0]]))).rejects.toThrow(/BAG_CODE_INVALID/);
      await expect(patient((x) => x.query("SELECT clinical_core.redeem_bag_code($1, $2)", [patientId, codes[1]]))).rejects.toThrow(/BAG_ALREADY_ACTIVE/);
      const left = await h.admin.query("SELECT clinical_core.plan_credits_left($1, 'PSYCHOTHERAPY') n", [plan.id]);
      expect(left.rows[0].n).toBe(2);
    });

    it("el consumo queda sin identidad y la glosa ciega es solo para Finanzas", async () => {
      const plan = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.care_plans WHERE funding_bag_public_no = $1", [bagNo])).id;
      await h.admin.query("SELECT clinical_core.consume_plan_credit($1, 'PSYCHOTHERAPY')", [plan]);
      const cols = Object.keys((await h.admin.query("SELECT * FROM org_anonymous.pae_consumptions")).rows[0]).sort();
      expect(cols).toEqual(["bag_id", "executed_on", "id", "service_kind"]);
      expect((await h.admin.query("SELECT clinical_core.plan_credits_left($1, 'PSYCHOTHERAPY') n", [plan])).rows[0].n).toBe(1);

      const line = await finance((x) => one<{ description: string; credits: number }>(x,
        "SELECT * FROM org_anonymous.pae_blind_invoice_line($1, current_date - 30, current_date)", [bagNo]));
      expect(line).toEqual({ description: `Bolsa Institucional Anónima N° ${bagNo} — 1 créditos ejecutados`, credits: 1 });
      await expect(client((x) => x.query("SELECT * FROM org_anonymous.pae_blind_invoice_line($1, current_date - 30, current_date)", [bagNo])))
        .rejects.toThrow(/BAG_FORBIDDEN/);
    });

    it("el cliente ve solo totales de sus bolsas", async () => {
      const mine = await client((x) => x.query("SELECT * FROM org_anonymous.bag_summary($1)", [id.client]));
      expect(mine.rowCount).toBe(1);
      expect(mine.rows[0]).toMatchObject({ credits_total: 3, credits_used: 1, credits_left: 2, codes_issued: null, codes_redeemed: null });
      await expect(client((x) => x.query("SELECT * FROM org_anonymous.bag_summary($1)", [id.otherClient]))).rejects.toThrow(/BAG_FORBIDDEN/);
      await expect(client((x) => x.query("SELECT * FROM org_anonymous.pae_bags"))).resolves.toHaveProperty("rowCount", 0);
      const staff = await finance((x) => x.query("SELECT * FROM org_anonymous.bag_summary($1)", [id.client]));
      expect(staff.rows[0]).toMatchObject({ codes_issued: 3, codes_redeemed: 1 });
    });

    it("la aplicación no puede consumir créditos fuera del flujo clínico", async () => {
      await expect(app.query("SELECT org_anonymous.consume_pae_credit($1, 'PSYCHOTHERAPY')", [bagNo])).rejects.toThrow(/permission denied/);
      await expect(app.query("SELECT org_anonymous.bag_credits_left($1, 'PSYCHOTHERAPY')", [bagNo])).rejects.toThrow(/permission denied/);
    });
  });
});
