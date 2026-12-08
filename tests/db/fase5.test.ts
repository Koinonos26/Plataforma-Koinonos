/**
 * Pruebas de la migración de Fase 5 (pagos, DTE, panel y auditoría):
 *  - checkout: montos, pasarela según cuotas, idempotencia y cancelación del
 *    checkout anterior sin pagar;
 *  - pagos: Oneclick solo SYSTEM, reserva del cargo, monto distinto (incidente
 *    sin RAISE), activación del plan, reintentos d+1/d+3/d+7 y agotamiento;
 *  - devoluciones con nota de crédito proporcional;
 *  - CAF: tipos por emisor, solapamiento, folios correlativos y agotamiento;
 *  - contingencia y rechazo del SII;
 *  - factura B2B (33 con IVA, 34 exenta) e idempotencia;
 *  - panel ejecutivo y paquetes de auditoría con sus permisos;
 *  - la nómina expone el folio del documento validado.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Fase 5: pagos, DTE, panel y auditoría", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  const id = {} as Record<"patientUser" | "patient" | "finance" | "auditor" | "admin", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    return (await c.query(sql, params)).rows[0] as T;
  }
  const as = (userId: string, role: string) => <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId, role }, fn);
  const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);
  const patient = <T>(fn: (c: pg.Client) => Promise<T>) => as(id.patientUser, "PATIENT")(fn);
  const finance = <T>(fn: (c: pg.Client) => Promise<T>) => as(id.finance, "FINANCE")(fn);

  async function newUser(name: string, role: string): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, updated_at) VALUES ($1, $2, '+56911112222', now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)`, [u.id, role]);
    return u.id;
  }
  const checkout = (plan: string, installments: number[], gateway: string, idem = randomUUID(), list?: number) => {
    const net = installments.reduce((a, b) => a + b, 0);
    return patient((c) => one<{ care_plan_id: string; payment_id: string; amount_clp: number; reused: boolean }>(c,
      `SELECT * FROM billing.checkout_plan($1, $2, $3, 0, 0, $4, $5::int[], '{}'::jsonb, 90, $6::billing."PaymentGateway", NULL, $7)`,
      [id.patient, plan, list ?? net, net, installments, gateway, idem]));
  };
  const incidents = async (kind: string, ref: string) =>
    Number((await one<{ n: string }>(h.admin, "SELECT count(*) n FROM platform.ops_incidents WHERE kind = $1 AND ref_id = $2", [kind, ref])).n);

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    id.patientUser = await newUser("Paciente", "PATIENT");
    id.finance = await newUser("Finanzas", "FINANCE");
    id.auditor = await newUser("Auditora", "AUDITOR");
    id.admin = await newUser("Administración", "ADMIN");
    id.patient = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ($1, '\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', '1985-05-05', 'ISAPRE', now()) RETURNING id`, [id.patientUser])).id;
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ---------------------------------------------------------------- checkout */

  describe("checkout", () => {
    it("valida montos, cuotas y pasarela", async () => {
      await expect(patient((c) => c.query(
        `SELECT billing.checkout_plan($1, 'S1', 100000, 0, 0, 90000, '{90000}'::int[], '{}'::jsonb, 90, 'KHIPU', NULL, $2)`, [id.patient, randomUUID()])))
        .rejects.toThrow(/CHECKOUT_AMOUNTS/);
      await expect(checkout("S1", [50_000, 50_000], "WEBPAY_PLUS")).rejects.toThrow(/CHECKOUT_GATEWAY_INSTALLMENTS/);
      await expect(checkout("S1", [50_000, 50_000], "BCI_PAGOS")).rejects.toThrow(/CHECKOUT_GATEWAY_INSTALLMENTS/);
      await expect(checkout("S1", [100_000], "BANK_TRANSFER")).rejects.toThrow(/B2B_ONLY/);
      await expect(as(id.finance, "FINANCE")((c) => c.query(
        `SELECT billing.checkout_plan($1, 'S1', 1000, 0, 0, 1000, '{1000}'::int[], '{}'::jsonb, 90, 'KHIPU', NULL, $2)`, [id.patient, randomUUID()])))
        .rejects.toThrow(/CHECKOUT_FORBIDDEN/);
    });

    it("es idempotente y un nuevo checkout cancela el anterior sin pagar", async () => {
      const key = randomUUID();
      const first = await checkout("D1", [35_000], "BCI_PAGOS", key);
      const again = await checkout("D1", [35_000], "BCI_PAGOS", key);
      expect(again).toMatchObject({ payment_id: first.payment_id, reused: true });
      const other = await checkout("D2", [45_000], "WEBPAY_PLUS");
      expect(other.care_plan_id).not.toBe(first.care_plan_id);
      const old = await one<{ status: string }>(h.admin, "SELECT status FROM clinical_core.care_plans WHERE id = $1", [first.care_plan_id]);
      expect(old.status).toBe("CANCELLED");
    });
  });

  /* ---------------------------------------------------------------- pagos */

  describe("pagos", () => {
    let plan: { care_plan_id: string; payment_id: string };

    beforeAll(async () => {
      plan = await checkout("S1", [40_000, 40_000, 40_000], "ONECLICK");
    });

    it("Oneclick solo lo inicia SYSTEM; el paciente paga a mano con Bci Pagos", async () => {
      await expect(patient((c) => c.query(`SELECT billing.payment_begin($1, 'ONECLICK', 'Kx1', NULL)`, [plan.payment_id]))).rejects.toThrow(/ONECLICK_SYSTEM_ONLY/);
      const amount = await patient((c) => one<{ a: number }>(c, `SELECT billing.payment_begin($1, 'BCI_PAGOS', 'Kbci1', 'Kbci1') a`, [plan.payment_id]));
      expect(amount.a).toBe(40_000);
      const found = await sys((c) => one<{ id: string }>(c, `SELECT id FROM billing.payment_lookup('BCI_PAGOS', 'Kbci1', NULL)`));
      expect(found.id).toBe(plan.payment_id);
    });

    it("la reserva del cargo impide dos cobros simultáneos", async () => {
      const a = await sys((c) => one<{ ok: boolean }>(c, "SELECT billing.payment_claim($1) ok", [plan.payment_id]));
      const b = await sys((c) => one<{ ok: boolean }>(c, "SELECT billing.payment_claim($1) ok", [plan.payment_id]));
      expect([a.ok, b.ok]).toEqual([true, false]);
      await expect(patient((c) => c.query("SELECT billing.payment_claim($1)", [plan.payment_id]))).rejects.toThrow(/SYSTEM_ONLY/);
    });

    it("un monto distinto deja incidente y no paga; el monto exacto activa el plan", async () => {
      const r = await sys((c) => one<{ r: string }>(c, `SELECT billing.payment_settle($1, true, 39999, 'tx1', 'OK', '{}'::jsonb) r`, [plan.payment_id]));
      expect(r.r).toBe("AMOUNT_MISMATCH");
      expect(await incidents("PAYMENT_AMOUNT_MISMATCH", plan.payment_id)).toBe(1);
      const ok = await sys((c) => one<{ r: string }>(c, `SELECT billing.payment_settle($1, true, 40000, 'tx1', 'OK', '{}'::jsonb) r`, [plan.payment_id]));
      expect(ok.r).toBe("PAID");
      const again = await sys((c) => one<{ r: string }>(c, `SELECT billing.payment_settle($1, true, 40000, 'tx1', 'OK', '{}'::jsonb) r`, [plan.payment_id]));
      expect(again.r).toBe("ALREADY_PAID");
      const cp = await one<{ status: string; ends_at: Date }>(h.admin, "SELECT status, ends_at FROM clinical_core.care_plans WHERE id = $1", [plan.care_plan_id]);
      expect(cp.status).toBe("ACTIVE");
      expect(cp.ends_at).not.toBeNull();
    });

    it("una cuota Oneclick rechazada programa reintentos d+1, d+3, d+7 y al agotarse abre incidente", async () => {
      const second = (await one<{ id: string }>(h.admin, "SELECT id FROM billing.payments WHERE care_plan_id = $1 AND installment_no = 2", [plan.care_plan_id])).id;
      await h.admin.query("UPDATE billing.payments SET due_on = current_date - 10 WHERE id = $1", [second]);
      await sys((c) => c.query(`SELECT billing.payment_settle($1, false, NULL, NULL, 'TBK_-1', '{}'::jsonb)`, [second]));
      const attempts = (await h.admin.query("SELECT attempt_no, scheduled_for::date - current_date + 10 AS d FROM billing.payment_attempts WHERE payment_id = $1 ORDER BY attempt_no", [second])).rows;
      expect(attempts.map((a) => a.d)).toEqual([1, 3, 7]);
      // Los tres reintentos ya vencieron (vencimiento hace 10 días): se ejecutan uno a uno.
      for (let i = 0; i < 3; i++) await sys((c) => c.query(`SELECT billing.payment_settle($1, false, NULL, NULL, 'TBK_-1', '{}'::jsonb)`, [second]));
      expect(await incidents("PAT_RETRIES_EXHAUSTED", second)).toBe(1);
    });

    it("la devolución parcial encola una nota de crédito proporcional a cada boleta", async () => {
      await h.admin.query(
        `INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, iva_clp, total_clp, description, payment_id)
         VALUES ($1, 'SPA', 41, 'QUEUED', 0, 40000, 0, 40000, 'Cuota 1 de 3', $2)`, [`test:${plan.payment_id}`, plan.payment_id]);
      await expect(patient((c) => c.query("SELECT billing.payment_refund($1, 1000, 'motivo largo')", [plan.payment_id]))).rejects.toThrow(/FINANCE_ONLY/);
      await expect(finance((c) => c.query("SELECT billing.payment_refund($1, 50000, 'motivo largo')", [plan.payment_id]))).rejects.toThrow(/REFUND_AMOUNT/);
      const n = await finance((c) => one<{ n: number }>(c, "SELECT billing.payment_refund($1, 10000, 'Sesión no realizada') n", [plan.payment_id]));
      expect(n.n).toBe(1);
      const nc = await one<{ dte_type: number; exempt_clp: number; total_clp: number }>(h.admin,
        "SELECT dte_type, exempt_clp, total_clp FROM billing.dte_documents WHERE payment_id = $1 AND dte_type = 61", [plan.payment_id]);
      expect(nc).toMatchObject({ dte_type: 61, exempt_clp: 10000, total_clp: 10000 });
      const p = await one<{ status: string; refunded_clp: number }>(h.admin, "SELECT status, refunded_clp FROM billing.payments WHERE id = $1", [plan.payment_id]);
      expect(p).toMatchObject({ status: "PAID", refunded_clp: 10000 });
    });
  });

  /* ---------------------------------------------------------------- DTE */

  describe("CAF, folios y despacho", () => {
    it("cada emisor solo registra sus tipos y los rangos no se solapan", async () => {
      await expect(finance((c) => c.query(`SELECT billing.caf_register('FOUNDATION', 41, 1, 10, '\\x00', now())`))).rejects.toThrow(/CAF_TYPE_NOT_ALLOWED/);
      await expect(finance((c) => c.query(`SELECT billing.caf_register('SPA', 34, 1, 10, '\\x00', now())`))).rejects.toThrow(/CAF_TYPE_NOT_ALLOWED/);
      await finance((c) => c.query(`SELECT billing.caf_register('FOUNDATION', 34, 1, 2, '\\x01', now())`));
      await expect(finance((c) => c.query(`SELECT billing.caf_register('FOUNDATION', 34, 2, 5, '\\x01', now())`))).rejects.toThrow(/CAF_OVERLAP/);
      await expect(patient((c) => c.query(`SELECT billing.caf_register('SPA', 41, 1, 10, '\\x00', now())`))).rejects.toThrow(/FINANCE_ONLY/);
    });

    it("factura 34 de la Fundación: folios correlativos y, sin CAF, incidente sin error", async () => {
      const ids: string[] = [];
      for (const k of ["a", "b", "c"]) {
        ids.push((await finance((c) => one<{ id: string }>(c,
          `SELECT billing.queue_b2b_invoice('FOUNDATION', '65111222-3', 'Colegio', 300000, 'Programa de convivencia escolar', NULL, NULL, NULL, $1) id`, [`fnd-${k}-12345678`]))).id);
      }
      const folios = [];
      for (const d of ids) folios.push((await sys((c) => c.query("SELECT * FROM billing.dte_assign_folio($1)", [d]))).rows[0]?.folio ?? null);
      expect(folios).toEqual([1, 2, null]);
      // Idempotente: el mismo DTE conserva su folio.
      expect((await sys((c) => one<{ folio: number }>(c, "SELECT * FROM billing.dte_assign_folio($1)", [ids[0]]))).folio).toBe(1);
      expect(await incidents("CAF_EXHAUSTED", ids[2]!)).toBe(1);
      const doc = await one<Record<string, number>>(h.admin, "SELECT dte_type, exempt_clp, iva_clp FROM billing.dte_documents WHERE id = $1", [ids[0]]);
      expect(doc).toMatchObject({ dte_type: 34, exempt_clp: 300000, iva_clp: 0 });
    });

    it("factura 33 de la SpA desglosa IVA y la clave de idempotencia la repite", async () => {
      const q = () => finance((c) => one<{ id: string }>(c,
        `SELECT billing.queue_b2b_invoice('SPA', '76555444-K', 'Empresa', 119000, 'Asesoría en salud organizacional', NULL, NULL, NULL, 'spa-b2b-0001') id`));
      const a = await q();
      expect((await q()).id).toBe(a.id);
      const d = await one<Record<string, number>>(h.admin, "SELECT dte_type, net_clp, iva_clp, total_clp FROM billing.dte_documents WHERE id = $1", [a.id]);
      expect(d).toMatchObject({ dte_type: 33, net_clp: 100000, iva_clp: 19000, total_clp: 119000 });
      await expect(finance((c) => c.query(
        `SELECT billing.queue_b2b_invoice('SPA', '76.555.444-K', 'Empresa', 1000, 'Descripción válida', NULL, NULL, NULL, 'spa-b2b-0002')`))).rejects.toThrow(/INVOICE_RECEIVER_RUT/);
      await expect(finance((c) => c.query(
        `SELECT billing.queue_b2b_invoice('SPA', '76555444-K', 'Empresa', 1000, NULL, 999999, '2026-01-01', '2026-01-31', 'spa-b2b-0003')`))).rejects.toThrow(/INVOICE_BAG_NOT_FOUND/);
    });

    it("contingencia con espera creciente, aceptación y rechazo con incidente", async () => {
      const d = (await one<{ id: string }>(h.admin, "SELECT id FROM billing.dte_documents WHERE idempotency_key = 'b2b:fnd-a-12345678'")).id;
      await sys((c) => c.query("SELECT billing.dte_mark($1, 'CONTINGENCY', NULL, NULL, 'SII no responde')", [d]));
      await sys((c) => c.query("SELECT billing.dte_mark($1, 'CONTINGENCY', NULL, NULL, 'SII no responde')", [d]));
      const r = await one<{ status: string; attempts: number; mins: number }>(h.admin,
        "SELECT status, attempts, round(extract(epoch FROM next_attempt_at - now()) / 60)::int mins FROM billing.dte_documents WHERE id = $1", [d]);
      expect(r).toMatchObject({ status: "CONTINGENCY", attempts: 2 });
      expect(r.mins).toBeGreaterThanOrEqual(9);
      // En contingencia con espera pendiente no se despacha.
      expect((await sys((c) => c.query("SELECT * FROM billing.dte_due(100) id"))).rows.map((x) => x.id)).not.toContain(d);
      await sys((c) => c.query("SELECT billing.dte_mark($1, 'ACCEPTED', 'track-1', 'db:abc', NULL)", [d]));
      await expect(sys((c) => c.query("SELECT billing.dte_mark($1, 'REJECTED', NULL, NULL, 'x')", [d]))).rejects.toThrow(/DTE_FINAL/);
      const d2 = (await one<{ id: string }>(h.admin, "SELECT id FROM billing.dte_documents WHERE idempotency_key = 'b2b:fnd-b-12345678'")).id;
      await sys((c) => c.query("SELECT billing.dte_mark($1, 'REJECTED', NULL, NULL, 'Firma inválida')", [d2]));
      expect(await incidents("DTE_REJECTED", d2)).toBe(1);
    });

    it("el XML se guarda una vez con su hash", async () => {
      const d = (await one<{ id: string }>(h.admin, "SELECT id FROM billing.dte_documents WHERE idempotency_key = 'b2b:spa-b2b-0001'")).id;
      const a = await sys((c) => one<{ k: string }>(c, "SELECT billing.dte_store_xml($1, convert_to('<DTE>' || repeat('a', 300) || '</DTE>', 'LATIN1')) k", [d]));
      const b = await sys((c) => one<{ k: string }>(c, "SELECT billing.dte_store_xml($1, convert_to('<DTE>otro</DTE>', 'LATIN1')) k", [d]));
      expect(a.k).toMatch(/^db:[0-9a-f]{64}$/);
      expect(b.k).toBe(a.k);
    });

    it("la alerta de folios lista los tipos bajo el 15 %", async () => {
      const low = (await finance((c) => c.query("SELECT issuer, dte_type FROM billing.caf_low_stock(15)"))).rows;
      expect(low).toEqual(expect.arrayContaining([{ issuer: "FOUNDATION", dte_type: 34 }, { issuer: "SPA", dte_type: 41 }]));
    });

    it("F29 en borrador: solo Finanzas y periodo al día 1", async () => {
      await expect(finance((c) => c.query(`SELECT billing.f29_compute('SPA', '2026-12-15', 0.125)`))).rejects.toThrow(/F29_PERIOD_INVALID/);
      await expect(patient((c) => c.query(`SELECT billing.f29_compute('SPA', '2026-12-01', 0.125)`))).rejects.toThrow(/FINANCE_ONLY/);
      // La factura 33 de arriba se timbra y se acepta: recién entonces cuenta como débito.
      await finance((c) => c.query(`SELECT billing.caf_register('SPA', 33, 1, 100, '\\x01', now())`));
      const d = (await one<{ id: string }>(h.admin, "SELECT id FROM billing.dte_documents WHERE idempotency_key = 'b2b:spa-b2b-0001'")).id;
      await sys((c) => c.query("SELECT * FROM billing.dte_assign_folio($1)", [d]));
      await sys((c) => c.query("SELECT billing.dte_mark($1, 'ACCEPTED', 't-33', NULL, NULL)", [d]));
      const period = (await one<{ p: string }>(h.admin, "SELECT to_char(date_trunc('month', now() AT TIME ZONE 'America/Santiago'), 'YYYY-MM-DD') p")).p;
      const f = await finance((c) => one<Record<string, unknown>>(c, `SELECT * FROM billing.f29_compute('SPA', $1::date, 0.125)`, [period]));
      expect(Number(f.debit_iva_clp)).toBe(19000);
    });
  });

  /* ---------------------------------------------------------------- panel y auditoría */

  describe("panel ejecutivo y auditoría", () => {
    it("los KPI son para Finanzas y Administración", async () => {
      const k = await finance((c) => one<{ k: Record<string, unknown> }>(c, "SELECT platform.executive_kpis(current_date, 40, 85) k"));
      expect(k.k).toHaveProperty("mrr_clp");
      expect(k.k).toHaveProperty("psychiatry_ij");
      expect(Number(k.k.collected_clp)).toBe(30000); // 40.000 cobrados − 10.000 devueltos
      await as(id.admin, "ADMIN")((c) => c.query("SELECT platform.executive_kpis(current_date, 40, 85)"));
      await expect(patient((c) => c.query("SELECT platform.executive_kpis(current_date, 40, 85)"))).rejects.toThrow(/EXECUTIVE_ONLY/);
    });

    it("los conjuntos de auditoría son solo para AUDITOR y SUPER_ADMIN, sin nombres ni RUT", async () => {
      const auditor = as(id.auditor, "AUDITOR");
      const chain = await auditor((c) => c.query("SELECT * FROM audit_core.export_dataset('chain_verification', now() - interval '1 year', now() + interval '1 day')"));
      expect(chain.rows).toHaveLength(0);
      const rec = await auditor((c) => c.query("SELECT r FROM audit_core.export_dataset('payments_dte_reconciliation', now() - interval '1 day', now() + interval '1 day') r"));
      expect(rec.rows.length).toBeGreaterThan(0);
      const row = rec.rows[0].r as Record<string, unknown>;
      expect(Object.keys(row).some((k) => /name|rut/i.test(k))).toBe(false);
      for (const ds of ["audit_log_clinical", "consents", "dte_issued", "caf_folios", "f29_drafts", "settlements", "k_anonymity", "isolation", "arcop", "blind_invoices", "screenings", "protocols"]) {
        await auditor((c) => c.query("SELECT * FROM audit_core.export_dataset($1, now() - interval '1 year', now() + interval '1 day')", [ds]));
      }
      await expect(auditor((c) => c.query("SELECT * FROM audit_core.export_dataset('nada', now(), now())"))).rejects.toThrow(/AUDIT_DATASET_UNKNOWN/);
      await expect(finance((c) => c.query("SELECT * FROM audit_core.export_dataset('dte_issued', now(), now())"))).rejects.toThrow(/AUDITOR_ONLY/);
    });

    it("la exportación queda en la bitácora y la cadena sigue íntegra", async () => {
      await as(id.auditor, "AUDITOR")((c) => c.query(
        "SELECT audit_core.log_package_export('TRIBUTARIA', now() - interval '1 year', now(), $1, true)", ["f".repeat(64)]));
      const log = await one<{ n: string }>(h.admin, "SELECT count(*) n FROM audit_core.audit_logs WHERE action = 'AUDIT_PACKAGE_EXPORTED' AND after_hash = $1", ["f".repeat(64)]);
      expect(Number(log.n)).toBe(1);
      expect((await h.admin.query("SELECT * FROM audit_core.verify_chain()")).rows).toHaveLength(0);
    });

    it("la nómina entrega el folio del documento validado", async () => {
      const cols = (await h.admin.query(
        "SELECT unnest(proargnames) n FROM pg_proc WHERE oid = 'clinical_core.payout_batch_rows'::regproc")).rows.map((r) => r.n);
      expect(cols).toContain("invoice_folio");
    });
  });
});
