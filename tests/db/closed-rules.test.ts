/**
 * Pruebas de la migración 0900: definiciones cerradas y ciclo de liquidación mensual.
 *  1. SLA de 24 horas de reloj sin sábados, domingos ni feriados nacionales
 *     (tabla editable system_holidays) y días hábiles bancarios.
 *  2. CRAFT Familias: 8 sesiones de 90 min, $160.000 general / $120.000 con
 *     vínculo S6 activo, 2 cuotas, boleta exenta por cuota y liquidación al
 *     facilitador sobre lo recaudado.
 *  3. Crisis y Duelo: 2 incluidas, 12 UF con retainer, 15 UF on-demand, 60 UF
 *     compleja o multisede, POR_COTIZAR solo a medida.
 *  4. y 5. IDOK: textos v0.9-draft y cortes provisorios congelados por campaña.
 *  6. Ciclo mensual: cierre, aviso, carga del documento, revisión, Lote 1,
 *     Lote 2 y paso al Lote 1 del mes siguiente.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

const THRESHOLDS = JSON.stringify({ cuts: [{ band: "VERDE", min: 1.0, max: 2.2 }, { band: "AMARILLO", min: 2.3, max: 3.3 }, { band: "ROJO", min: 3.4, max: 5.0 }] });
const FILE = Buffer.alloc(200, 1);
const SHA = "a".repeat(64);

run("Definiciones cerradas y liquidación mensual (migración 0900)", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  const id = {} as Record<"admin" | "finance" | "orgAdmin" | "org" | "otherOrg" | "otherOrgAdmin" | "psyUser" | "psy" | "socUser" | "soc" | "lateUser" | "late", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    return (await c.query(sql, params)).rows[0] as T;
  }
  const as = (userId: string, role: string) => <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId, role }, fn);
  const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);

  async function newUser(name: string, role: string, orgId: string | null = null, rutHash: string | null = null): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, rut_hash, updated_at) VALUES ($1, $2, '+56911112222', $3, now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name, rutHash]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)`, [u.id, role, orgId]);
    return u.id;
  }
  async function newPractitioner(userId: string, profession = "PSICOLOGIA") {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties)
       VALUES ($1, $2, now(), $3, '{}') RETURNING id`, [userId, `RNPI-${userId.slice(0, 6)}`, profession])).id;
  }
  async function newPatient() {
    const p = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', '1980-01-01', 'FONASA', now()) RETURNING id`)).id;
    const tpl = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.consent_templates WHERE version LIKE 'adulto%' LIMIT 1")).id;
    const cid = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash) VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p, tpl])).id;
    await h.admin.query(`UPDATE clinical_core.consents SET status='SIGNED', otp_hash=repeat('f',64), signer_ip='200.1.1.1' WHERE id=$1`, [cid]);
    return p;
  }

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    id.org = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('UNIVERSITY', 'Universidad de prueba') RETURNING id`)).id;
    id.otherOrg = (await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('CLINIC', 'Clínica sin retainer') RETURNING id`)).id;
    id.admin = await newUser("Equipo Koinonos", "ADMIN");
    id.finance = await newUser("Finanzas", "FINANCE");
    id.orgAdmin = await newUser("RR.HH. Universidad", "ORG_CLIENT_ADMIN", id.org);
    id.otherOrgAdmin = await newUser("RR.HH. Clínica", "ORG_CLIENT_ADMIN", id.otherOrg);
    id.psyUser = await newUser("Psicóloga BHE", "PSYCHOLOGIST", null, "hash-psy");
    id.psy = await newPractitioner(id.psyUser);
    id.socUser = await newUser("Psiquiatra Sociedad", "PSYCHIATRIST");
    id.soc = await newPractitioner(id.socUser, "PSIQUIATRIA");
    id.lateUser = await newUser("Psicólogo Atrasado", "PSYCHOLOGIST", null, "hash-late");
    id.late = await newPractitioner(id.lateUser);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ------------------------------------------------- 1. SLA y feriados */

  describe("SLA y feriados", () => {
    it("viernes 17:00 vence el lunes 17:00; los feriados nacionales se saltan", async () => {
      const at = async (from: string) => (await one<{ t: string }>(h.admin,
        `SELECT to_char(platform.add_business_hours($1::timestamptz, 24) AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD HH24:MI') t`, [from])).t;
      expect(await at("2026-12-11 17:00 America/Santiago")).toBe("2026-12-14 17:00");
      expect(await at("2027-09-17 17:00 America/Santiago")).toBe("2027-09-21 00:00"); // pedido en feriado (17 de septiembre): corre desde el lunes 00:00
    });

    it("la tabla system_holidays no tiene feriados regionales y la administración la edita", async () => {
      const cols = await h.admin.query("SELECT column_name FROM information_schema.columns WHERE table_schema='platform' AND table_name='system_holidays'");
      expect(cols.rows.map((r) => r.column_name)).not.toContain("region");
      await expect(h.admin.query("INSERT INTO platform.system_holidays (day, name, scope) VALUES ('2027-06-07', 'Regional', 'REGIONAL')")).rejects.toThrow(/scope_check/);
      const upd = await as(id.admin, "ADMIN")((c) => c.query("UPDATE platform.system_holidays SET name = name || '' WHERE day = '2027-01-01'"));
      expect(upd.rowCount).toBe(1);
      const denied = await as(id.psyUser, "PSYCHOLOGIST")((c) => c.query("UPDATE platform.system_holidays SET name = 'x' WHERE day = '2027-01-01'"));
      expect(denied.rowCount).toBe(0);
    });

    it("el 31 de diciembre es hábil para el SLA pero no para el banco", async () => {
      const r = await one<{ biz: boolean; bank: boolean; next: string }>(h.admin,
        "SELECT platform.is_business_day('2026-12-31') biz, platform.is_bank_business_day('2026-12-31') bank, platform.next_bank_business_day('2026-12-31')::text next");
      expect(r).toEqual({ biz: true, bank: false, next: "2027-01-04" });
    });
  });

  /* ---------------------------------------------------------- 2. CRAFT */

  describe("CRAFT Familias", () => {
    let group: string;
    let general: string;
    let preferente: string;
    let payment: string;

    beforeAll(async () => {
      group = (await as(id.psyUser, "PSYCHOLOGIST")((c) => one<{ id: string }>(c,
        `INSERT INTO clinical_core.craft_groups (title, facilitator_id, starts_on, capacity) VALUES ('CRAFT Verano', $1, current_date, 10) RETURNING id`, [id.psy]))).id;
    });

    it("el grupo por defecto tiene 8 sesiones de 90 minutos", async () => {
      const g = await one<{ sessions_planned: number; session_minutes: number }>(h.admin, "SELECT sessions_planned, session_minutes FROM clinical_core.craft_groups WHERE id = $1", [group]);
      expect(g).toEqual({ sessions_planned: 8, session_minutes: 90 });
    });

    it("tarifa general $160.000 y preferente $120.000 con vínculo S6 activo, en 2 cuotas", async () => {
      const s6 = await newPatient();
      await h.admin.query(
        `INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, list_price_clp, net_price_clp, installments, sessions_total, started_at, funding_source)
         VALUES ($1, 'S6', 'ACTIVE', 1000000, 1000000, 3, '{}', now(), 'PRIVATE')`, [s6]);
      const fam1 = await newPatient();
      const fam2 = await newPatient();
      const psy = as(id.psyUser, "PSYCHOLOGIST");
      general = (await psy((c) => one<{ e: string }>(c, "SELECT clinical_core.craft_enroll($1, $2, 'MADRE_PADRE') e", [group, fam1]))).e;
      preferente = (await psy((c) => one<{ e: string }>(c, "SELECT clinical_core.craft_enroll($1, $2, 'PAREJA', 'DIRECTO', $3) e", [group, fam2, s6]))).e;
      const plans = await h.admin.query(
        `SELECT e.id, e.price_code, cp.net_price_clp, cp.installments FROM clinical_core.craft_enrollments e
           JOIN clinical_core.care_plans cp ON cp.id = e.care_plan_id WHERE e.group_id = $1`, [group]);
      const byId = Object.fromEntries(plans.rows.map((r) => [r.id, r]));
      expect(byId[general]).toMatchObject({ price_code: "CRAFT_GENERAL", net_price_clp: 160000, installments: 2 });
      expect(byId[preferente]).toMatchObject({ price_code: "CRAFT_S6_PREFERENTE", net_price_clp: 120000, installments: 2 });
      // Vincular a un paciente sin S6 activo no se permite.
      await expect(psy((c) => c.query("SELECT clinical_core.craft_link_s6($1, $2)", [general, fam2]))).rejects.toThrow(/CRAFT_S6_LINK_INVALID/);
      // El vínculo posterior cambia la tarifa mientras no haya pagos.
      expect((await psy((c) => one<{ c: string }>(c, "SELECT clinical_core.craft_link_s6($1, $2) c", [general, s6]))).c).toBe("CRAFT_S6_PREFERENTE");
      expect((await psy((c) => one<{ c: string }>(c, "SELECT clinical_core.craft_link_s6($1, NULL) c", [general]))).c).toBe("CRAFT_GENERAL");
    });

    it("con una cuota pagada la tarifa queda fija", async () => {
      const plan = (await one<{ p: string }>(h.admin, "SELECT care_plan_id p FROM clinical_core.craft_enrollments WHERE id = $1", [preferente])).p;
      payment = (await one<{ id: string }>(h.admin,
        `INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, care_plan_id, installment_no, paid_at)
         VALUES ($1, 'ONECLICK', 'PAID', 60000, $2, 1, now()) RETURNING id`, [randomUUID(), plan])).id;
      await expect(as(id.psyUser, "PSYCHOLOGIST")((c) => c.query("SELECT clinical_core.craft_link_s6($1, NULL)", [preferente]))).rejects.toThrow(/CRAFT_PRICE_LOCKED/);
      const st = await as(id.psyUser, "PSYCHOLOGIST")((c) => c.query("SELECT * FROM clinical_core.craft_payment_status($1)", [group]));
      expect(st.rows.find((r) => r.enrollment_id === preferente)).toMatchObject({ paid_installments: 1, paid_clp: 60000 });
    });

    it("cada cuota recaudada genera boleta exenta y línea del facilitador según su nivel", async () => {
      const pending = await sys((c) => c.query("SELECT billing.craft_payments_to_settle() id"));
      expect(pending.rows.map((r) => r.id)).toContain(payment);
      const settle = () => sys((c) => one<{ id: string }>(c, "SELECT billing.record_craft_settlement($1, 65, 68, 70, 15.25, 0) id", [payment]));
      const lineId = (await settle()).id;
      expect((await settle()).id).toBe(lineId); // idempotente
      const line = await one<Record<string, unknown>>(h.admin, "SELECT * FROM billing.specialist_settlement_lines WHERE id = $1", [lineId]);
      expect(line).toMatchObject({ practitioner_id: id.psy, appointment_id: null, net_collected_clp: 60000, gross_fee_clp: 39000, retention_clp: 5948 });
      const dte = await one<Record<string, unknown>>(h.admin, "SELECT dte_type, exempt_clp, total_clp, description FROM billing.dte_documents WHERE idempotency_key = $1", [`b41:craft:${payment}`]);
      expect(dte).toMatchObject({ dte_type: 41, exempt_clp: 60000, total_clp: 60000 });
      expect(String(dte.description)).toContain("cuota 1 de 2");
      await expect(as(id.psyUser, "PSYCHOLOGIST")((c) => c.query("SELECT billing.record_craft_settlement($1, 65, 68, 70, 15.25, 0)", [payment]))).rejects.toThrow(/SYSTEM_ONLY/);
      // Lo que queda en la línea se borra para no mezclar con el ciclo mensual de abajo.
      await h.admin.query("DELETE FROM billing.specialist_settlement_lines WHERE id = $1", [lineId]);
    });
  });

  /* --------------------------------------------------------- 3. Crisis */

  describe("Crisis y Duelo", () => {
    beforeAll(async () => {
      await as(id.admin, "ADMIN")((c) => c.query(
        "INSERT INTO clinical_core.crisis_retainers (organization_id, valid_from, valid_until) VALUES ($1, current_date - 10, current_date + 355)", [id.org]));
    });
    const req = (who: () => <T>(fn: (c: pg.Client) => Promise<T>) => Promise<T>, org: () => string, kind: string, sites: string[] | null, reason: string | null = null) =>
      who()((c) => one<{ kind: string; billable_uf: string | null; pricing_status: string; billing_note: string }>(c,
        "SELECT * FROM clinical_core.request_crisis_activation($1, $2, 'FALLECIMIENTO', $3, 'Evento crítico en la comunidad educativa.', $4)", [org(), kind, sites, reason]));
    const uni = () => as(id.orgAdmin, "ORG_CLIENT_ADMIN");
    const clinic = () => as(id.otherOrgAdmin, "ORG_CLIENT_ADMIN");

    it("2 incluidas, la 3ª a 12 UF; multisede a 60 UF; sin retainer 15 UF", async () => {
      const a = [await req(uni, () => id.org, "BRIEF_CONTAINMENT", ["Campus Chillán"]), await req(uni, () => id.org, "BRIEF_CONTAINMENT", null),
        await req(uni, () => id.org, "BRIEF_CONTAINMENT", ["Campus Chillán"])];
      expect(a.map((x) => [Number(x.billable_uf), x.pricing_status])).toEqual([[0, "INCLUIDA_RETAINER"], [0, "INCLUIDA_RETAINER"], [12, "TARIFA_FIJA"]]);
      const multi = await req(uni, () => id.org, "BRIEF_CONTAINMENT", ["Campus Chillán", "Campus Concepción"]);
      expect(multi).toMatchObject({ kind: "COMPLEX_DEPLOYMENT", pricing_status: "TARIFA_FIJA" });
      expect(Number(multi.billable_uf)).toBe(60);
      expect(Number((await req(uni, () => id.org, "COMPLEX_DEPLOYMENT", ["Sede central"])).billable_uf)).toBe(60);
      const onDemand = await req(clinic, () => id.otherOrg, "BRIEF_CONTAINMENT", ["Pabellón"]);
      expect(Number(onDemand.billable_uf)).toBe(15);
      expect(onDemand.billing_note).toContain("15 UF");
    });

    it("POR_COTIZAR solo para despliegues a medida con motivo", async () => {
      await expect(req(uni, () => id.org, "CUSTOM_DEPLOYMENT", ["Sede"])).rejects.toThrow(/CRISIS_CUSTOM_REASON/);
      await expect(req(uni, () => id.org, "BRIEF_CONTAINMENT", ["Sede"], "MULTI_SEMANA")).rejects.toThrow(/CRISIS_CUSTOM_REASON/);
      const custom = await req(uni, () => id.org, "CUSTOM_DEPLOYMENT", ["Sede"], "TRASLADO_VIATICOS");
      expect(custom).toMatchObject({ kind: "CUSTOM_DEPLOYMENT", pricing_status: "POR_COTIZAR", billable_uf: null });
      await expect(h.admin.query(
        `INSERT INTO clinical_core.crisis_activations (organization_id, kind, event_type, summary, requested_by, sla_due_at, billable_uf, pricing_status)
         VALUES ($1, 'COMPLEX_DEPLOYMENT', 'OTRO', 'Evento de prueba manual.', $2, now(), NULL, 'POR_COTIZAR')`, [id.org, id.admin])).rejects.toThrow(/crisis_quote_only_custom|crisis_price_present/);
    });
  });

  /* ------------------------------------------------------------ 4-5. IDOK */

  describe("IDOK-42", () => {
    it("ítems en DRAFT_WORKING_COPY v0.9-draft y textos inmutables", async () => {
      const items = await h.admin.query("SELECT DISTINCT status, instrument_version FROM org_anonymous.idok_items");
      expect(items.rows).toEqual([{ status: "DRAFT_WORKING_COPY", instrument_version: "v0.9-draft" }]);
      await expect(h.admin.query("UPDATE org_anonymous.idok_item_texts SET text = text || '.' WHERE instrument_version = 'v0.9-draft'")).rejects.toThrow(/IDOK_TEXT_VERSION_IMMUTABLE/);
    });

    it("la campaña congela versión y cortes; la calibración puede cambiar", async () => {
      const adm = as(id.admin, "ADMIN");
      await expect(adm((c) => c.query(
        "SELECT * FROM org_anonymous.create_idok_campaign($1, 'x', current_date, current_date + 5, false, ARRAY['a'], 'v9.9', $2::jsonb, 'PROVISIONAL')", [id.org, THRESHOLDS])))
        .rejects.toThrow(/IDOK_VERSION_INCOMPLETE/);
      await expect(adm((c) => c.query(
        "SELECT * FROM org_anonymous.create_idok_campaign($1, 'x', current_date, current_date + 5, false, ARRAY['a'], 'v0.9-draft', '{\"cuts\":[]}'::jsonb, 'PROVISIONAL')", [id.org])))
        .rejects.toThrow(/IDOK_THRESHOLDS_INVALID/);
      const c1 = await adm((c) => one<{ campaign_id: string }>(c,
        "SELECT * FROM org_anonymous.create_idok_campaign($1, 'Clima 2027', current_date, current_date + 5, false, ARRAY['Docentes'], 'v0.9-draft', $2::jsonb, 'PROVISIONAL')", [id.org, THRESHOLDS]));
      const row = await one<{ instrument_version: string; calibration_status: string; thresholds_json: { cuts: { band: string; min: number }[] } }>(h.admin,
        "SELECT instrument_version, calibration_status, thresholds_json FROM org_anonymous.idok_campaigns WHERE id = $1", [c1.campaign_id]);
      expect(row.instrument_version).toBe("v0.9-draft");
      expect(row.calibration_status).toBe("PROVISIONAL");
      expect(row.thresholds_json.cuts.map((x) => [x.band, x.min])).toEqual([["VERDE", 1], ["AMARILLO", 2.3], ["ROJO", 3.4]]);
      await expect(h.admin.query(`UPDATE org_anonymous.idok_campaigns SET thresholds_json = jsonb_set(thresholds_json, '{cuts,2,min}', '3.0') WHERE id = $1`, [c1.campaign_id]))
        .rejects.toThrow(/IDOK_SNAPSHOT_IMMUTABLE/);
      await expect(h.admin.query("UPDATE org_anonymous.idok_campaigns SET instrument_version = 'v1.0' WHERE id = $1", [c1.campaign_id])).rejects.toThrow(/IDOK_SNAPSHOT_IMMUTABLE/);
      await h.admin.query("UPDATE org_anonymous.idok_campaigns SET calibration_status = 'CALIBRATED' WHERE id = $1", [c1.campaign_id]);
    });
  });

  /* ------------------------------------------------- 6. Ciclo mensual */

  describe("Ciclo de liquidación mensual", () => {
    const OCT = "2026-10-01";
    const NOV = "2026-11-01";
    const ms: Record<"psy" | "soc" | "late", string> = { psy: "", soc: "", late: "" };
    const psy = () => as(id.psyUser, "PSYCHOLOGIST");
    const soc = () => as(id.socUser, "PSYCHIATRIST");
    const late = () => as(id.lateUser, "PSYCHOLOGIST");
    const fin = () => as(id.finance, "FINANCE");

    async function line(practitioner: string, amount: number, period = OCT, noShow = false) {
      await h.admin.query(
        `INSERT INTO billing.specialist_settlement_lines (idempotency_key, practitioner_id, appointment_id, period, net_collected_clp, share_pct,
           gross_fee_clp, retention_pct, retention_clp, net_payable_clp, is_no_show, accrual_status)
         VALUES ($1, $2, NULL, $3, $4, 65, 0, 0, 0, 0, $5, 'ACCRUED')`, [randomUUID(), practitioner, period, amount, noShow]);
    }
    const submit = (who: () => <T>(fn: (c: pg.Client) => Promise<T>) => Promise<T>, settlement: string, o: Partial<{ kind: string; folio: number; issuer: string; hash: string; receiver: string; gross: number; verified: boolean }> = {}) =>
      who()((c) => one<{ invoice_id: string; status: string; batch: string }>(c,
        `SELECT * FROM clinical_core.settlement_submit_invoice($1, $2, $3, $4, $5, $6, $7, 'application/pdf', $8, $9, 'PDF_TEXT', $10)`,
        [settlement, o.kind ?? "BHE", o.folio ?? 101, o.issuer ?? "12.345.678-5", o.hash ?? "hash-psy", o.receiver ?? "78.432.617-9",
          o.gross ?? 0, FILE, SHA, o.verified ?? true]));
    const status = async (settlement: string) => (await one<{ status: string }>(h.admin, "SELECT status FROM clinical_core.monthly_settlements WHERE id = $1", [settlement])).status;

    beforeAll(async () => {
      await h.admin.query(`INSERT INTO billing.specialist_finance_profiles (practitioner_id) VALUES ($1), ($2) ON CONFLICT DO NOTHING`, [id.psy, id.late]);
      await h.admin.query(
        `INSERT INTO billing.specialist_finance_profiles (practitioner_id, merit_level, tax_regime, society_rut) VALUES ($1, 'LEADER', 'PROFESSIONAL_SOCIETY', '76.543.210-3')
         ON CONFLICT (practitioner_id) DO UPDATE SET merit_level = 'LEADER', tax_regime = 'PROFESSIONAL_SOCIETY', society_rut = '76.543.210-3'`, [id.soc]);
      await line(id.psy, 50_000);
      await line(id.psy, 50_000);
      await line(id.psy, 50_000, OCT, true);
      await line(id.soc, 200_000);
      await line(id.late, 42_500);
    });

    it("la vista previa (OPEN) aplica la fórmula y el cierre congela con glosa", async () => {
      expect((await sys((c) => one<{ n: number }>(c, "SELECT clinical_core.settlement_compute($1, false, 65, 68, 70, 15.25, 0) n", [OCT]))).n).toBe(3);
      const open = await one<Record<string, unknown>>(h.admin, "SELECT * FROM clinical_core.monthly_settlements WHERE practitioner_id = $1 AND period = $2", [id.psy, OCT]);
      // total 150.000 · descuento 35 % = 52.500 · bruto 97.500 · retención 15,25 % = 14.869 · líquido 82.631
      expect(open).toMatchObject({ status: "OPEN", total_atenciones_clp: "150000", descuento_plataforma_clp: "52500", monto_bruto_boleta_clp: "97500",
        retencion_sii_clp: "14869", liquido_a_pagar_clp: "82631", sessions_no_show: 1, glosa: null });
      await expect(sys((c) => c.query("SELECT clinical_core.settlement_compute('2099-01-01', true, 65, 68, 70, 15.25, 0)"))).rejects.toThrow(/SETTLEMENT_TOO_EARLY/);
      await expect(psy()((c) => c.query("SELECT clinical_core.settlement_compute($1, true, 65, 68, 70, 15.25, 0)", [OCT]))).rejects.toThrow(/SYSTEM_ONLY/);

      await sys((c) => c.query("SELECT clinical_core.settlement_compute($1, true, 65, 68, 70, 15.25, 0)", [OCT]));
      const rows = await h.admin.query("SELECT * FROM clinical_core.monthly_settlements WHERE period = $1", [OCT]);
      for (const r of rows.rows) ms[r.practitioner_id === id.psy ? "psy" : r.practitioner_id === id.soc ? "soc" : "late"] = r.id;
      const p = rows.rows.find((r) => r.id === ms.psy)!;
      expect(p.status).toBe("CLOSED");
      expect(p.glosa).toBe(`Servicios profesionales de Psicología prestados a Koinonos SpA durante octubre 2026 — Liquidación N° ${p.settlement_no}`);
      const s = rows.rows.find((r) => r.id === ms.soc)!;
      // Líder 70 %: bruto 140.000, Sociedad de Profesionales sin retención.
      expect(s).toMatchObject({ monto_bruto_boleta_clp: "140000", retencion_sii_clp: "0", liquido_a_pagar_clp: "140000", tier_pct: "70.00" });
      expect(s.glosa).toContain("Servicios profesionales de Psiquiatría");
      expect(Number(p.settlement_no)).toBeGreaterThanOrEqual(1001);
    });

    it("lo cerrado no cambia y las transiciones fuera de orden se rechazan", async () => {
      await expect(h.admin.query("UPDATE clinical_core.monthly_settlements SET total_atenciones_clp = 1, descuento_plataforma_clp = 0, monto_bruto_boleta_clp = 1, retencion_sii_clp = 0, liquido_a_pagar_clp = 1 WHERE id = $1", [ms.psy]))
        .rejects.toThrow(/SETTLEMENT_FROZEN/);
      await expect(h.admin.query("DELETE FROM clinical_core.monthly_settlements WHERE id = $1", [ms.psy])).rejects.toThrow(/SETTLEMENT_IMMUTABLE/);
      await expect(h.admin.query("UPDATE clinical_core.monthly_settlements SET status = 'INVOICE_RECEIVED' WHERE id = $1", [ms.psy])).rejects.toThrow(/SETTLEMENT_TRANSITION/);
      await expect(h.admin.query("UPDATE billing.specialist_settlement_lines SET net_collected_clp = 1 WHERE practitioner_id = $1", [id.psy])).rejects.toThrow(/SETTLEMENT_LINE_FROZEN/);
      // Una línea nueva del mes ya cerrado queda para el mes siguiente.
      await line(id.psy, 10_000);
      expect((await sys((c) => one<{ n: number }>(c, "SELECT clinical_core.settlement_compute($1, true, 65, 68, 70, 15.25, 0) n", [OCT]))).n).toBe(0);
    });

    it("el aviso del día 2 deja la notificación en el portal y registra el correo", async () => {
      const due = await sys((c) => c.query("SELECT * FROM clinical_core.settlements_due_notice()"));
      expect(due.rows.map((r) => r.id).sort()).toEqual(Object.values(ms).sort());
      for (const m of Object.values(ms)) {
        await sys((c) => c.query("SELECT clinical_core.settlement_mark_notice($1, true, 'Liquidación lista', 'Emite tu boleta.')", [m]));
      }
      expect(await status(ms.psy)).toBe("NOTICE_SENT");
      expect((await sys((c) => c.query("SELECT * FROM clinical_core.settlements_due_notice()"))).rowCount).toBe(0);
      const n = await psy()((c) => c.query("SELECT kind, link FROM clinical_core.practitioner_notifications"));
      expect(n.rows).toEqual([{ kind: "liquidacion_mensual", link: `/clinico/billetera/liquidaciones/${ms.psy}` }]);
    });

    it("la carga valida receptor, monto exacto, tipo de documento, emisor y dueño", async () => {
      await expect(submit(psy, ms.psy, { gross: 97_499 })).rejects.toThrow(/INVOICE_AMOUNT_MISMATCH/);
      await expect(submit(psy, ms.psy, { gross: 97_500, receiver: "76.000.000-0" })).rejects.toThrow(/INVOICE_RECEIVER_MISMATCH/);
      await expect(submit(psy, ms.psy, { gross: 97_500, kind: "FACTURA_EXENTA" })).rejects.toThrow(/INVOICE_KIND_MISMATCH/);
      await expect(submit(psy, ms.psy, { gross: 97_500, hash: "otro" })).rejects.toThrow(/INVOICE_ISSUER_MISMATCH/);
      await expect(submit(late, ms.psy, { gross: 97_500, hash: "hash-late" })).rejects.toThrow(/SETTLEMENT_FORBIDDEN/);
      const ok = await submit(psy, ms.psy, { gross: 97_500, receiver: "78432617-9" });
      expect(ok.status).toBe("VALIDATED");
      expect(await status(ms.psy)).toBe("INVOICE_RECEIVED");
      await expect(submit(psy, ms.psy, { gross: 97_500, folio: 102 })).rejects.toThrow(/INVOICE_NOT_EXPECTED/);
      // Simula que llegó el día 4 a las 17:00 (dentro del plazo del Lote 1).
      await h.admin.query("UPDATE clinical_core.settlement_invoices SET received_at = '2026-11-04 17:00 America/Santiago' WHERE id = $1", [ok.invoice_id]);
    });

    it("Finanzas revisa: rechazo con motivo devuelve la liquidación; aprobación la valida", async () => {
      const first = await submit(soc, ms.soc, { kind: "FACTURA_EXENTA", issuer: "76.543.210-3", hash: "", gross: 140_000, verified: false });
      expect(first.status).toBe("PENDING_REVIEW");
      await expect(psy()((c) => c.query("SELECT clinical_core.settlement_review_invoice($1, true, NULL)", [first.invoice_id]))).rejects.toThrow(/FINANCE_ONLY/);
      await expect(fin()((c) => c.query("SELECT clinical_core.settlement_review_invoice($1, false, 'no')", [first.invoice_id]))).rejects.toThrow(/INVOICE_REJECT_REASON/);
      await fin()((c) => c.query("SELECT clinical_core.settlement_review_invoice($1, false, 'Falta la glosa obligatoria')", [first.invoice_id]));
      expect(await status(ms.soc)).toBe("NOTICE_SENT");
      const second = await submit(soc, ms.soc, { kind: "FACTURA_EXENTA", issuer: "76.543.210-3", hash: "", gross: 140_000, verified: false });
      await fin()((c) => c.query("SELECT clinical_core.settlement_review_invoice($1, true, NULL)", [second.invoice_id]));
      // Llegó el día 7: va al Lote 2.
      await h.admin.query("UPDATE clinical_core.settlement_invoices SET received_at = '2026-11-07 10:00 America/Santiago' WHERE id = $1", [second.invoice_id]);
      const notes = await soc()((c) => c.query("SELECT kind FROM clinical_core.practitioner_notifications ORDER BY created_at"));
      expect(notes.rows.map((r) => r.kind)).toEqual(["liquidacion_mensual", "boleta_rechazada", "boleta_validada"]);
    });

    it("Lote 1 el día 5 hábil, Lote 2 el día 10 hábil y el resto pasa al mes siguiente", async () => {
      const cal = await one<{ batch1_on: string; batch2_on: string }>(h.admin, "SELECT batch1_on::text, batch2_on::text FROM clinical_core.settlement_calendar($1)", [OCT]);
      expect(cal).toEqual({ batch1_on: "2026-11-05", batch2_on: "2026-11-10" });
      const dec = await one<{ batch1_on: string }>(h.admin, "SELECT batch1_on::text FROM clinical_core.settlement_calendar('2026-11-01')");
      expect(dec.batch1_on).toBe("2026-12-07"); // el 5 cae sábado
      await expect(sys((c) => c.query("SELECT clinical_core.settlement_run_batch('2099-01-01', 1)"))).rejects.toThrow(/BATCH_TOO_EARLY/);

      const b1 = (await sys((c) => one<{ id: string }>(c, "SELECT clinical_core.settlement_run_batch($1, 1) id", [OCT]))).id;
      expect((await sys((c) => one<{ id: string }>(c, "SELECT clinical_core.settlement_run_batch($1, 1) id", [OCT]))).id).toBe(b1);
      expect(await status(ms.psy)).toBe("PAID_BATCH_1");
      expect(await status(ms.soc)).toBe("INVOICE_RECEIVED");
      const batch1 = await one<{ settlements: number; total_liquido_clp: string; pay_on: string }>(h.admin, "SELECT settlements, total_liquido_clp, pay_on::text FROM clinical_core.payout_batches WHERE id = $1", [b1]);
      expect(batch1).toEqual({ settlements: 1, total_liquido_clp: "82631", pay_on: "2026-11-05" });

      await sys((c) => c.query("SELECT clinical_core.settlement_run_batch($1, 2)", [OCT]));
      expect(await status(ms.soc)).toBe("PAID_BATCH_2");
      expect(await status(ms.late)).toBe("ROLLED_OVER");
      await expect(h.admin.query("UPDATE clinical_core.monthly_settlements SET status = 'NOTICE_SENT' WHERE id = $1", [ms.psy])).rejects.toThrow(/SETTLEMENT_TRANSITION|SETTLEMENT_PAID/);
    });

    it("la nómina es solo para Finanzas y marca las cuentas faltantes", async () => {
      await psy()((c) => c.query(
        `INSERT INTO billing.specialist_payout_accounts (practitioner_id, holder_name, holder_rut, bank_name, account_type, account_number_enc, account_last4)
         VALUES ($1, 'Psicóloga BHE', '12345678-5', 'Banco de Prueba', 'CORRIENTE', '\\x0102', '4321')`, [id.psy]));
      await expect(late()((c) => c.query(
        `INSERT INTO billing.specialist_payout_accounts (practitioner_id, holder_name, holder_rut, bank_name, account_type, account_number_enc, account_last4)
         VALUES ($1, 'Otra persona', '12345678-5', 'Banco', 'VISTA', '\\x01', '0001')`, [id.psy]))).rejects.toThrow(/row-level security/);
      const b1 = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.payout_batches WHERE period = $1 AND batch_no = 1", [OCT])).id;
      const b2 = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.payout_batches WHERE period = $1 AND batch_no = 2", [OCT])).id;
      await expect(psy()((c) => c.query("SELECT * FROM clinical_core.payout_batch_rows($1)", [b1]))).rejects.toThrow(/FINANCE_ONLY/);
      const r1 = await fin()((c) => c.query("SELECT * FROM clinical_core.payout_batch_rows($1)", [b1]));
      expect(r1.rows).toHaveLength(1);
      expect(r1.rows[0]).toMatchObject({ has_account: true, liquido_clp: "82631", bank_name: "Banco de Prueba" });
      const r2 = await fin()((c) => c.query("SELECT has_account FROM clinical_core.payout_batch_rows($1)", [b2]));
      expect(r2.rows).toEqual([{ has_account: false }]);
    });

    it("la liquidación reprogramada se paga en el Lote 1 del mes siguiente", async () => {
      const r = await submit(late, ms.late, { gross: 27_625, hash: "hash-late", folio: 77 });
      expect(r).toMatchObject({ status: "VALIDATED", batch: "NEXT_MONTH_BATCH_1" });
      expect(await status(ms.late)).toBe("ROLLED_OVER");
      await sys((c) => c.query("SELECT clinical_core.settlement_run_batch($1, 1)", [NOV]));
      expect(await status(ms.late)).toBe("PAID_BATCH_1");
      const b = await one<{ period: string; batch_no: number }>(h.admin,
        "SELECT b.period::text, b.batch_no FROM clinical_core.monthly_settlements m JOIN clinical_core.payout_batches b ON b.id = m.payout_batch_id WHERE m.id = $1", [ms.late]);
      expect(b).toEqual({ period: NOV, batch_no: 1 });
    });
  });
});
