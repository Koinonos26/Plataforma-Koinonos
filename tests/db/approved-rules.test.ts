/**
 * Pruebas de la migración 0500: las 7 reglas aprobadas el 07-12-2026.
 *  1. Base de honorarios = boleta íntegra; devengo retenido (HELD) si el plan no recaudó.
 *  2. Phantom equity: pool ≤ 5 %, anexo inmutable, bad leaver con causal y final.
 *  3. Recetas: vigencias permitidas, cálculo en hora de Chile, FEA y aviso del día 25.
 *  4. RUN del profesional para FHIR solo a clínicos, dirección médica y SYSTEM.
 *  5-6. Bandeja de avisos idempotente, wamid final, avisos in-app e incidencias.
 *  7. Encuestas de calidad para el bono de permanencia.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Reglas aprobadas (migración 0500)", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  const id = {} as Record<"psyUser" | "psy" | "drUser" | "dr" | "finUser" | "adminUser" | "patUser" | "pat" | "otherUser" | "other" | "plan" | "inst", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    const r = await c.query(sql, params);
    return r.rows[0] as T;
  }
  const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);

  async function newUser(name: string, role: string): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, updated_at) VALUES ($1, $2, '+56911112222', now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)`, [u.id, role]);
    return u.id;
  }
  async function newPractitioner(userId: string, profession: string, canPrescribe = false) {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties, can_prescribe)
       VALUES ($1, $2, now(), $3, '{}', $4) RETURNING id`, [userId, `RNPI-${userId.slice(0, 6)}`, profession, canPrescribe])).id;
  }
  async function newPatient(userId: string | null) {
    const p = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, user_id, updated_at)
       VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', '1988-06-01', 'ISAPRE', $1, now()) RETURNING id`, [userId])).id;
    const tpl = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.consent_templates WHERE version LIKE 'adulto%' LIMIT 1")).id;
    const cid = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash)
       VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p, tpl])).id;
    await h.admin.query(`UPDATE clinical_core.consents SET status='SIGNED', otp_hash=repeat('f',64), signer_ip='200.1.1.1' WHERE id=$1`, [cid]);
    return p;
  }
  async function newPlan(patientId: string, funding = "PRIVATE", price = 170_000) {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, list_price_clp, net_price_clp, installments, sessions_total, started_at, funding_source)
       VALUES ($1, 'S1', 'ACTIVE', $2, $2, 3, '{"PSYCHOTHERAPY": 4}', now(), $3) RETURNING id`, [patientId, price, funding])).id;
  }
  async function completedAppointment(plan: string, practitioner: string, patient: string, daysAgo: number) {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, care_plan_id, service_kind, modality, starts_at, ends_at, status, session_number)
       VALUES ($1, $2, $3, 'PSYCHOTHERAPY', 'ONLINE', now() - make_interval(days => $4), now() - make_interval(days => $4) + interval '50 min', 'COMPLETED',
               (SELECT coalesce(max(session_number), 0) + 1 FROM clinical_core.appointments WHERE care_plan_id = $3)) RETURNING id`,
      [patient, practitioner, plan, daysAgo])).id;
  }
  const pay = (plan: string, amount: number, status = "PAID") =>
    h.admin.query(`INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, care_plan_id, paid_at) VALUES ($1, 'ONECLICK', $2, $3, $4, now())`,
      [randomUUID(), status, amount, plan]);
  const settle = (appt: string, base: number) =>
    asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, async (c) =>
      (await one<{ id: string }>(c, "SELECT billing.record_settlement($1, $2, 65, 68, 70, 16, 0) id", [appt, base])).id);
  const line = (sid: string) => one<{ accrual_status: string; net_collected_clp: number; gross_fee_clp: number; released_at: Date | null }>(h.admin,
    "SELECT accrual_status, net_collected_clp, gross_fee_clp, released_at FROM billing.specialist_settlement_lines WHERE id = $1", [sid]);

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    id.psyUser = await newUser("Daniela Psicóloga", "PSYCHOLOGIST");
    id.psy = await newPractitioner(id.psyUser, "PSYCHOLOGIST");
    id.drUser = await newUser("Pedro Psiquiatra", "PSYCHIATRIST");
    id.dr = await newPractitioner(id.drUser, "PSYCHIATRIST", true);
    id.finUser = await newUser("Finanzas", "FINANCE");
    id.adminUser = await newUser("Admin", "ADMIN");
    id.patUser = await newUser("Ana Paciente", "PATIENT");
    id.pat = await newPatient(id.patUser);
    id.otherUser = await newUser("Otra Paciente", "PATIENT");
    id.other = await newPatient(id.otherUser);
    id.plan = await newPlan(id.pat);
    // Relación de cuidado (para leer la ficha y prescribir).
    await h.admin.query(`INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true), ($1, $3, false)`, [id.pat, id.psy, id.dr]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ------------------------------------------------------------- Regla 1 */

  describe("1. honorarios sobre la boleta íntegra y devengo por cuota recaudada", () => {
    it("sin recaudación suficiente la línea queda HELD; se libera FIFO cuando la cuota se paga", async () => {
      await pay(id.plan, 42_500); // primera cuota PAT
      const a1 = await completedAppointment(id.plan, id.psy, id.pat, 10);
      const a2 = await completedAppointment(id.plan, id.psy, id.pat, 3);
      const s1 = await settle(a1, 42_500);
      expect(await line(s1)).toMatchObject({ accrual_status: "ACCRUED", net_collected_clp: 42_500, gross_fee_clp: 27_625 });
      // Segunda cuota PAT fallida: la sesión 2 no se paga hasta recuperarla.
      await pay(id.plan, 42_500, "FAILED");
      const s2 = await settle(a2, 42_500);
      expect((await line(s2)).accrual_status).toBe("HELD");

      expect((await sys((c) => c.query("SELECT * FROM billing.release_held_settlements()"))).rowCount).toBe(0);
      await pay(id.plan, 42_500); // reintento exitoso de la cuota
      const released = await sys((c) => c.query("SELECT * FROM billing.release_held_settlements()"));
      expect(released.rows.map((r) => r.settlement_id)).toEqual([s2]);
      const l2 = await line(s2);
      expect(l2.accrual_status).toBe("ACCRUED");
      expect(l2.released_at).not.toBeNull();
    });

    it("un contracargo (pago REVERSED) deja de contar como recaudado", async () => {
      const plan = await newPlan(id.pat);
      await h.admin.query(`INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, care_plan_id) VALUES ($1, 'ONECLICK', 'REVERSED', 42500, $2)`, [randomUUID(), plan]);
      const a = await completedAppointment(plan, id.psy, id.pat, 1);
      expect((await line(await settle(a, 42_500))).accrual_status).toBe("HELD");
    });

    it("planes institucionales (no PRIVATE) devengan de inmediato", async () => {
      const plan = await newPlan(id.pat, "CONVENIO");
      const a = await completedAppointment(plan, id.psy, id.pat, 1);
      expect((await line(await settle(a, 42_500))).accrual_status).toBe("ACCRUED");
    });

    it("solo SYSTEM libera retenciones", async () => {
      await expect(asUser(app, { userId: id.finUser, role: "FINANCE" }, (c) => c.query("SELECT * FROM billing.release_held_settlements()")))
        .rejects.toThrow(/permission denied|JOBS_ONLY/);
    });
  });

  /* ------------------------------------------------------------- Regla 2 */

  describe("2. phantom equity", () => {
    const fin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.finUser, role: "FINANCE" }, fn);

    it("Finanzas registra el anexo; el pool total no supera el 5 %", async () => {
      await fin((c) => c.query("INSERT INTO billing.phantom_equity_grants (practitioner_id, annex_signed_at, pool_share_pct) VALUES ($1, '2025-01-10', 3)", [id.psy]));
      await expect(fin((c) => c.query("INSERT INTO billing.phantom_equity_grants (practitioner_id, annex_signed_at, pool_share_pct) VALUES ($1, '2025-02-01', 2.5)", [id.dr])))
        .rejects.toThrow(/PHANTOM_POOL_EXCEEDED/);
      await fin((c) => c.query("INSERT INTO billing.phantom_equity_grants (practitioner_id, annex_signed_at, pool_share_pct) VALUES ($1, '2025-02-01', 2)", [id.dr]));
    });

    it("la fecha del anexo no se modifica", async () => {
      await expect(fin((c) => c.query("UPDATE billing.phantom_equity_grants SET annex_signed_at = '2024-01-01' WHERE practitioner_id = $1", [id.psy])))
        .rejects.toThrow(/PHANTOM/);
    });

    it("bad leaver exige causal y es definitivo", async () => {
      await expect(fin((c) => c.query("UPDATE billing.phantom_equity_grants SET status = 'BAD_LEAVER' WHERE practitioner_id = $1", [id.dr])))
        .rejects.toThrow();
      await fin((c) => c.query("UPDATE billing.phantom_equity_grants SET status = 'BAD_LEAVER', leaver_reason = 'DESVIO_PACIENTES' WHERE practitioner_id = $1", [id.dr]));
      await expect(fin((c) => c.query("UPDATE billing.phantom_equity_grants SET status = 'ACTIVE', leaver_reason = NULL WHERE practitioner_id = $1", [id.dr])))
        .rejects.toThrow(/PHANTOM/);
    });

    it("cada profesional ve solo su anexo y no puede editarlo", async () => {
      const own = await asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, (c) => c.query("SELECT practitioner_id FROM billing.phantom_equity_grants"));
      expect(own.rows.map((r) => r.practitioner_id)).toEqual([id.psy]);
      const upd = await asUser(app, { userId: id.psyUser, role: "PSYCHOLOGIST" }, (c) =>
        c.query("UPDATE billing.phantom_equity_grants SET pool_share_pct = 5 WHERE practitioner_id = $1", [id.psy]));
      expect(upd.rowCount).toBe(0);
    });
  });

  /* ------------------------------------------------------------- Regla 3 */

  describe("3. recetas: vigencia y firma electrónica avanzada", () => {
    const issue = (kind: string, validDays: number, permanent = false, issuedAt = "now()") =>
      asUser(app, { userId: id.drUser, role: "PSYCHIATRIST" }, (c) => one<{ id: string; valid_until: string | null }>(c,
        `INSERT INTO clinical_core.prescriptions (patient_id, practitioner_id, kind, items_enc, verification_code, issued_at, valid_days, is_permanent)
         VALUES ($1, $2, $3, '\\x00', $4, ${issuedAt}, $5, $6) RETURNING id, valid_until::text`,
        [id.pat, id.dr, kind, randomUUID().slice(0, 14), validDays, permanent]));

    it("retenida y cheque: solo 30 días; simple: 30/60/90/180 o permanente", async () => {
      expect((await issue("RETAINED", 30)).valid_until).not.toBeNull();
      expect((await issue("CHEQUE", 30)).valid_until).not.toBeNull();
      await expect(issue("RETAINED", 60)).rejects.toThrow(/prescription_validity/);
      await expect(issue("CHEQUE", 30, true)).rejects.toThrow(/prescription_validity/);
      await expect(issue("SIMPLE", 45)).rejects.toThrow(/prescription_validity/);
      expect((await issue("SIMPLE", 180)).valid_until).not.toBeNull();
      expect((await issue("SIMPLE", 30, true)).valid_until).toBeNull();
    });

    it("la vigencia se cuenta desde la fecha de emisión en Chile", async () => {
      // 02:00 UTC del 8 de diciembre todavía es 7 de diciembre en Chile (UTC−3).
      const r = await issue("SIMPLE", 30, false, "'2026-12-08T02:00:00Z'::timestamptz");
      expect(r.valid_until).toBe("2027-01-06");
    });

    it("retenida sin FEA queda PENDIENTE_FEA; el webhook (SYSTEM) la firma una sola vez", async () => {
      const rx = await issue("CHEQUE", 30);
      const state = () => one<{ s: string }>(h.admin, "SELECT clinical_core.prescription_state($1) s", [rx.id]).then((r) => r.s);
      expect(await state()).toBe("PENDIENTE_FEA");
      await expect(asUser(app, { userId: id.drUser, role: "PSYCHIATRIST" }, (c) =>
        c.query("INSERT INTO clinical_core.prescription_signatures (prescription_id, provider, signature_ref, signed_document_sha256) VALUES ($1, 'x', 'ref-1', $2)", [rx.id, "a".repeat(64)])))
        .rejects.toThrow();
      const sign = () => sys(async (c) => (await one<{ ok: boolean }>(c, "SELECT clinical_core.record_prescription_signature($1, 'proveedor-fea', 'firma-123', $2) ok", [rx.id, "B".repeat(64)])).ok);
      expect(await sign()).toBe(true);
      expect(await sign()).toBe(false);
      expect(await state()).toBe("VIGENTE");
      const simple = await issue("SIMPLE", 30);
      await expect(sys((c) => c.query("SELECT clinical_core.record_prescription_signature($1, 'p', 'firma-1', $2)", [simple.id, "c".repeat(64)])))
        .rejects.toThrow(/RX_FEA_NOT_REQUIRED/);
    });

    it("aviso del día 25: solo recetas firmadas y vigentes, una vez", async () => {
      const rx = await issue("RETAINED", 30, false, "now() - interval '25 days'");
      const unsigned = await issue("RETAINED", 30, false, "now() - interval '25 days'");
      await sys((c) => c.query("SELECT clinical_core.record_prescription_signature($1, 'proveedor-fea', 'firma-25', $2)", [rx.id, "d".repeat(64)]));
      const claim = () => sys((c) => c.query("SELECT prescription_id FROM clinical_core.claim_rx_expiry_alerts(25)"));
      const first = (await claim()).rows.map((r) => r.prescription_id);
      expect(first).toContain(rx.id);
      expect(first).not.toContain(unsigned.id);
      expect((await claim()).rows.map((r) => r.prescription_id)).not.toContain(rx.id);
    });
  });

  /* ------------------------------------------------------------- Regla 4 */

  describe("4. RUN del profesional para FHIR", () => {
    it("lo obtienen clínicos y SYSTEM, no pacientes", async () => {
      await h.admin.query("UPDATE platform.users SET rut_enc = '\\x0102' WHERE id = $1", [id.drUser]);
      const q = (ctx: { userId?: string; role: string }) => asUser(ctx.role === "SYSTEM" ? jobs : app, ctx, (c) =>
        c.query("SELECT practitioner_id FROM clinical_core.practitioner_run_enc($1::uuid[])", [[id.dr]]));
      expect((await q({ userId: id.psyUser, role: "PSYCHOLOGIST" })).rowCount).toBe(1);
      expect((await q({ role: "SYSTEM" })).rowCount).toBe(1);
      expect((await q({ userId: id.patUser, role: "PATIENT" })).rowCount).toBe(0);
    });
  });

  /* ---------------------------------------------------------- Reglas 5-6 */

  describe("5-6. bandeja de avisos, in-app e incidencias", () => {
    const key = "e".repeat(64);
    const enqueue = (recipient: string) => sys((c) => c.query(
      `INSERT INTO clinical_core.notification_outbox (idempotency_key, ref_id, trigger_type, patient_id, recipient_user_id, primary_channel, params)
       VALUES ($1, $2, 'recordatorio_48h', $3, $4, 'WHATSAPP', '{"whatsapp":["Ana"]}') ON CONFLICT (idempotency_key, recipient_user_id) DO NOTHING`,
      [key, id.plan, id.pat, recipient]));

    it("la misma clave no se repite para el mismo destinatario", async () => {
      expect((await enqueue(id.patUser)).rowCount).toBe(1);
      expect((await enqueue(id.patUser)).rowCount).toBe(0);
    });

    it("con wamid el registro solo puede quedar en un estado final", async () => {
      await expect(sys((c) => c.query("UPDATE clinical_core.notification_outbox SET status = 'RETRY', wamid = 'wamid.X' WHERE idempotency_key = $1", [key])))
        .rejects.toThrow(/outbox_wamid_final/);
      await sys((c) => c.query("UPDATE clinical_core.notification_outbox SET status = 'SENT', wamid = 'wamid.X' WHERE idempotency_key = $1", [key]));
    });

    it("la aplicación no escribe en la bandeja; ADMIN la lee", async () => {
      await expect(asUser(app, { userId: id.adminUser, role: "ADMIN" }, (c) => c.query(
        `INSERT INTO clinical_core.notification_outbox (idempotency_key, ref_id, trigger_type, patient_id, recipient_user_id, primary_channel)
         VALUES ($1, $2, 'recordatorio_2h', $3, $4, 'EMAIL')`, ["f".repeat(64), id.plan, id.pat, id.patUser]))).rejects.toThrow();
      const r = await asUser(app, { userId: id.adminUser, role: "ADMIN" }, (c) => c.query("SELECT id FROM clinical_core.notification_outbox"));
      expect(r.rowCount).toBeGreaterThan(0);
      const p = await asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("SELECT id FROM clinical_core.notification_outbox"));
      expect(p.rowCount).toBe(0);
    });

    it("avisos in-app: el paciente ve los suyos y solo puede marcarlos como leídos", async () => {
      await sys((c) => c.query(`INSERT INTO clinical_core.patient_notifications (patient_id, kind, title, body, link) VALUES ($1, 'recordatorio_48h', 'Tu atención es en 2 días', 'lunes 10:30', '/portal/agenda')`, [id.pat]));
      const mine = await asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("SELECT id FROM clinical_core.patient_notifications"));
      expect(mine.rowCount).toBe(1);
      const other = await asUser(app, { userId: id.otherUser, role: "PATIENT" }, (c) => c.query("SELECT id FROM clinical_core.patient_notifications"));
      expect(other.rowCount).toBe(0);
      const read = await asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("UPDATE clinical_core.patient_notifications SET read_at = now()"));
      expect(read.rowCount).toBe(1);
      await expect(asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("UPDATE clinical_core.patient_notifications SET title = 'x'")))
        .rejects.toThrow(/permission denied/);
    });

    it("incidencias: las crea SYSTEM, las ve y resuelve ADMIN", async () => {
      await sys((c) => c.query("INSERT INTO platform.ops_incidents (kind, detail) VALUES ('WHATSAPP_PERMANENT_ERROR', 'recordatorio_48h: 131026')"));
      const admin = { userId: id.adminUser, role: "ADMIN" };
      const open = await asUser(app, admin, (c) => c.query("SELECT id FROM platform.ops_incidents WHERE resolved_at IS NULL"));
      expect(open.rowCount).toBe(1);
      const done = await asUser(app, admin, (c) => c.query("UPDATE platform.ops_incidents SET resolved_at = now(), resolved_by = $1", [id.adminUser]));
      expect(done.rowCount).toBe(1);
      const pat = await asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("SELECT id FROM platform.ops_incidents"));
      expect(pat.rowCount).toBe(0);
    });

    it("el aviso ROM 24 h informa la cita (clave de idempotencia por cita)", async () => {
      const appt = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, care_plan_id, service_kind, modality, starts_at, ends_at, status, session_number)
         VALUES ($1, $2, $3, 'PSYCHOTHERAPY', 'ONLINE', now() + interval '20 hours', now() + interval '21 hours', 'SCHEDULED', 5) RETURNING id`,
        [id.pat, id.psy, await newPlan(id.pat)])).id;
      const r = await sys((c) => c.query("SELECT DISTINCT appointment_id FROM clinical_core.rom_dispatch_due(24, '{1,5,9}', '{PHQ9,GAD7}')"));
      expect(r.rows.map((x) => x.appointment_id)).toEqual([appt]);
    });

    it("plan_risk_snapshot entrega créditos pagados y vencimiento (solo SYSTEM)", async () => {
      const snap = await sys((c) => one<{ credits_left: number }>(c, "SELECT * FROM clinical_core.plan_risk_snapshot($1)", [id.plan]));
      expect(Number(snap.credits_left)).toBeGreaterThanOrEqual(0);
      await expect(asUser(app, { userId: id.patUser, role: "PATIENT" }, (c) => c.query("SELECT * FROM clinical_core.plan_risk_snapshot($1)", [id.plan])))
        .rejects.toThrow(/permission denied/);
    });
  });

  /* ------------------------------------------------------------- Regla 7 */

  describe("7. encuestas de calidad para el bono", () => {
    it("el paciente evalúa solo sesiones realizadas, una vez por sesión", async () => {
      const done = await completedAppointment(id.plan, id.psy, id.pat, 2);
      const submit = (ctx: { userId: string; role: string }, appt: string, s = 9) =>
        asUser(app, ctx, (c) => c.query("SELECT clinical_core.submit_nps_rating($1, $2::smallint, 8::smallint, NULL)", [appt, s]));
      await submit({ userId: id.patUser, role: "PATIENT" }, done);
      await expect(submit({ userId: id.patUser, role: "PATIENT" }, done)).rejects.toThrow(/NPS_ALREADY_SUBMITTED/);
      await expect(submit({ userId: id.otherUser, role: "PATIENT" }, done)).rejects.toThrow(/NPS_FORBIDDEN/);
      await expect(submit({ userId: id.patUser, role: "PATIENT" }, await completedAppointment(id.plan, id.psy, id.pat, 1), 11)).rejects.toThrow();
    });

    it("el profesional ve su resumen anual pero no las respuestas individuales", async () => {
      const psy = { userId: id.psyUser, role: "PSYCHOLOGIST" };
      const rows = await asUser(app, psy, (c) => c.query("SELECT * FROM clinical_core.specialist_nps_ratings"));
      expect(rows.rowCount).toBe(0);
      const year = Number(new Intl.DateTimeFormat("en", { timeZone: "America/Santiago", year: "numeric" }).format(new Date()));
      const s = await asUser(app, psy, (c) => one<{ ratings: number; specialist_avg: string }>(c, "SELECT * FROM clinical_core.my_rating_summary($1)", [year]));
      expect(s.ratings).toBe(1);
      expect(Number(s.specialist_avg)).toBe(9);
      const fin = await asUser(app, { userId: id.finUser, role: "FINANCE" }, (c) => c.query("SELECT score_specialist_0_10 FROM clinical_core.specialist_nps_ratings"));
      expect(fin.rowCount).toBe(1);
    });
  });
});
