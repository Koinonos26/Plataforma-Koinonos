/**
 * Pruebas de la migración 0400 (Fase 3): reglas de agenda, inasistencia,
 * cancelación tardía, SMA, liquidación al especialista, boletas por sesión,
 * procesos programados, telemetría, alertas, ARCOP y directorio de profesionales.
 * Todas las reglas viven en PostgreSQL; aquí se prueban con los roles reales.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Agenda, SMA y billetera (migración 0400)", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  type IdKey = "appt1" | "clin" | "clinUser" | "directorUser" | "done" | "mev" | "mevUser" | "noShow" | "other" | "otherUser" | "patient" | "patientUser" | "plan" | "plan2" | "plan3" | "romAppt" | "sma" | "stranger" | "strangerUser";
  const id = {} as Record<IdKey, string>;
  let adultTemplate = "";

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    const r = await c.query(sql, params);
    return r.rows[0] as T;
  }

  async function newUser(name: string, role: string): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id`,
      [`${name}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)`, [u.id, role]);
    return u.id;
  }

  async function newPractitioner(userId: string, profession: string, rnpi = true) {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties)
       VALUES ($1, $2, $3, $4, '{}') RETURNING id`,
      [userId, `RNPI-${userId.slice(0, 6)}`, rnpi ? new Date() : null, profession])).id;
  }

  async function newPatient(opts: { birth?: string; userId?: string; consent?: boolean } = {}) {
    const p = (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, user_id, updated_at)
       VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', $1, 'ISAPRE', $2, now()) RETURNING id`,
      [opts.birth ?? "1988-06-01", opts.userId ?? null])).id;
    if (opts.consent) {
      const cid = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash)
         VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p, adultTemplate])).id;
      await h.admin.query(`UPDATE clinical_core.consents SET status='SIGNED', otp_hash=repeat('f',64), signer_ip='200.1.1.1' WHERE id=$1`, [cid]);
    }
    return p;
  }

  async function newPlan(patientId: string, credits: Record<string, number>, extra = "") {
    return (await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, list_price_clp, net_price_clp, installments, sessions_total, started_at ${extra ? ", ends_at" : ""})
       VALUES ($1, 'D1', 'ACTIVE', 200000, 200000, 1, $2, now() ${extra ? `, ${extra}` : ""}) RETURNING id`,
      [patientId, JSON.stringify(credits)])).id;
  }

  const patientCtx = () => ({ userId: id.patientUser, role: "PATIENT" });
  const clinCtx = () => ({ userId: id.clinUser, role: "PSYCHOLOGIST" });

  /** Reserva en el día d (desde mañana) a la hora h (UTC) del bloque público. */
  function book(ctx: { userId: string; role: string }, patient: string, plan: string, startsSql: string, minutes = 50, practitioner = id.clin) {
    return asUser(app, ctx, async (c) => {
      const apptId = randomUUID();
      const r = await one<{ n: number }>(c,
        `SELECT clinical_core.book_appointment($1, $2, $3, $4, 'PSYCHOTHERAPY', 'ONLINE', ${startsSql}, ${startsSql} + make_interval(mins => $5)) AS n`,
        [apptId, patient, practitioner, plan, minutes]);
      return { apptId, session: Number(r.n) };
    });
  }
  const credits = (plan: string, kind = "PSYCHOTHERAPY") =>
    one<{ n: number }>(h.admin, "SELECT clinical_core.plan_credits_left($1, $2) n", [plan, kind]).then((r) => Number(r.n));
  const status = (appt: string) =>
    one<{ status: string }>(h.admin, "SELECT status FROM clinical_core.appointments WHERE id = $1", [appt]).then((r) => r.status);
  /** Mueve una cita en el tiempo (solo preparación del escenario). */
  const moveTo = (appt: string, offsetSql: string, minutes = 50) =>
    h.admin.query(`UPDATE clinical_core.appointments SET starts_at = now() + ${offsetSql}, ends_at = now() + ${offsetSql} + make_interval(mins => $2) WHERE id = $1`, [appt, minutes]);

  beforeAll(async () => {
    h = await createHarness();
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    adultTemplate = (await one<{ id: string }>(h.admin, "SELECT id FROM clinical_core.consent_templates WHERE version LIKE 'adulto%' LIMIT 1")).id;

    id.clinUser = await newUser("Daniela Psicóloga", "PSYCHOLOGIST");
    id.clin = await newPractitioner(id.clinUser, "PSYCHOLOGIST");
    id.otherUser = await newUser("Otro Profesional", "PSYCHOLOGIST");
    id.other = await newPractitioner(id.otherUser, "PSYCHOLOGIST", false);
    id.mevUser = await newUser("Médico MEV", "MEV_PHYSICIAN");
    id.mev = await newPractitioner(id.mevUser, "MEV_PHYSICIAN");
    id.directorUser = await newUser("Directora", "MEDICAL_DIRECTOR");

    id.patientUser = await newUser("Paciente", "PATIENT");
    id.patient = await newPatient({ userId: id.patientUser, consent: true });
    id.plan = await newPlan(id.patient, { PSYCHOTHERAPY: 3 });
    id.strangerUser = await newUser("Ajena", "PATIENT");
    id.stranger = await newPatient({ userId: id.strangerUser });

    // Bloque público de 8 horas desde mañana a la misma hora.
    await h.admin.query(
      `INSERT INTO clinical_core.availability_blocks (practitioner_id, starts_at, ends_at, modality, service_kinds, is_public)
       VALUES ($1, date_trunc('hour', now()) + interval '1 day', date_trunc('hour', now()) + interval '1 day 8 hours', 'ONLINE', '{PSYCHOTHERAPY}', true)`,
      [id.clin]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  const T0 = "date_trunc('hour', now()) + interval '1 day'";

  /* ------------------------------------------------------------ Reserva */

  describe("reserva", () => {
    it("el paciente reserva en un bloque público y se crea la relación de cuidado", async () => {
      const r = await book(patientCtx(), id.patient, id.plan, T0);
      id.appt1 = r.apptId;
      expect(r.session).toBe(1);
      expect(await credits(id.plan)).toBe(2);
      const team = await one<{ n: string }>(h.admin,
        "SELECT count(*) n FROM clinical_core.care_team_members WHERE patient_id = $1 AND practitioner_id = $2 AND is_lead", [id.patient, id.clin]);
      expect(Number(team.n)).toBe(1);
    });

    it("rechaza una hora ya tomada", async () => {
      await expect(book(patientCtx(), id.patient, id.plan, `${T0} + interval '20 min'`)).rejects.toThrow(/BOOK_SLOT_TAKEN/);
    });

    it("rechaza horarios fuera de un bloque de disponibilidad", async () => {
      await expect(book(patientCtx(), id.patient, id.plan, `${T0} + interval '9 hours'`)).rejects.toThrow(/BOOK_NO_AVAILABILITY/);
    });

    it("no permite reservar para otra persona", async () => {
      await expect(book({ userId: id.strangerUser, role: "PATIENT" }, id.patient, id.plan, `${T0} + interval '2 hours'`)).rejects.toThrow(/BOOK_FORBIDDEN/);
    });

    it("no reserva sin créditos del tipo", async () => {
      await book(patientCtx(), id.patient, id.plan, `${T0} + interval '1 hour'`);
      await book(patientCtx(), id.patient, id.plan, `${T0} + interval '2 hours'`);
      expect(await credits(id.plan)).toBe(0);
      await expect(book(patientCtx(), id.patient, id.plan, `${T0} + interval '3 hours'`)).rejects.toThrow(/BOOK_NO_CREDITS/);
    });

    it("rechaza las sesiones grupales por esta vía", async () => {
      await expect(asUser(app, patientCtx(), (c) => c.query(
        `SELECT clinical_core.book_appointment($1, $2, $3, $4, 'MEV_GROUP_SMA', 'SMA_GROUP', ${T0}, ${T0} + interval '1 hour')`,
        [randomUUID(), id.patient, id.clin, id.plan]))).rejects.toThrow(/BOOK_USE_SMA/);
    });

    it("la aplicación no escribe citas ni planes directamente", async () => {
      await expect(asUser(app, clinCtx(), (c) => c.query(
        `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, service_kind, modality, session_number, starts_at, ends_at)
         VALUES ($1, $2, 'PSYCHOTHERAPY', 'ONLINE', 1, now() + interval '3 days', now() + interval '3 days 50 min')`,
        [id.patient, id.clin]))).rejects.toThrow(/permission denied/);
      await expect(asUser(app, patientCtx(), (c) => c.query(
        `UPDATE clinical_core.care_plans SET sessions_total = '{"PSYCHOTHERAPY": 99}' WHERE id = $1`, [id.plan]))).rejects.toThrow(/permission denied/);
    });

    it("practitioner_busy muestra solo inicio y término de las horas ocupadas", async () => {
      const rows = await asUser(app, { userId: id.strangerUser, role: "PATIENT" }, async (c) =>
        (await c.query("SELECT * FROM clinical_core.practitioner_busy($1, now(), now() + interval '30 days')", [id.clin])).rows);
      expect(rows).toHaveLength(3);
      expect(Object.keys(rows[0]!).sort()).toEqual(["ends_at", "starts_at"]);
      const anon = await asUser(app, { role: "PATIENT" }, async (c) =>
        (await c.query("SELECT * FROM clinical_core.practitioner_busy($1, now(), now() + interval '30 days')", [id.clin])).rows);
      expect(anon).toHaveLength(0);
    });
  });

  /* ---------------------------------------------- Cancelación e inasistencia */

  describe("cancelación e inasistencia", () => {
    it("cancelar con 24 h o más devuelve el crédito", async () => {
      await moveTo(id.appt1, "interval '3 days'");
      expect(await asUser(app, patientCtx(), async (c) =>
        (await one<{ s: string }>(c, "SELECT clinical_core.cancel_appointment($1, 'Viaje') s", [id.appt1])).s)).toBe("CANCELLED_BY_PATIENT");
      expect(await credits(id.plan)).toBe(1);
    });

    it("cancelar con menos de 24 h se trata como inasistencia y consume el crédito", async () => {
      const { apptId } = await book(patientCtx(), id.patient, id.plan, `${T0} + interval '4 hours'`);
      await moveTo(apptId, "interval '3 hours'");
      expect(await asUser(app, patientCtx(), async (c) =>
        (await one<{ s: string }>(c, "SELECT clinical_core.cancel_appointment($1, 'Enfermo') s", [apptId])).s)).toBe("CANCELLED_LATE");
      const used = await one<{ u: Record<string, number> }>(h.admin, "SELECT sessions_used u FROM clinical_core.care_plans WHERE id = $1", [id.plan]);
      expect(used.u.PSYCHOTHERAPY).toBe(1);
      expect(await credits(id.plan)).toBe(0);
      await expect(asUser(app, patientCtx(), (c) => c.query("SELECT clinical_core.cancel_appointment($1, 'x')", [apptId]))).rejects.toThrow(/APPT_NOT_CANCELLABLE/);
    });

    it("la cancelación del profesional no consume crédito", async () => {
      const plan = await newPlan(id.patient, { PSYCHOTHERAPY: 1 });
      const { apptId } = await book(patientCtx(), id.patient, plan, `${T0} + interval '5 hours'`);
      await moveTo(apptId, "interval '1 hour'");
      expect(await asUser(app, clinCtx(), async (c) =>
        (await one<{ s: string }>(c, "SELECT clinical_core.cancel_appointment($1, 'Licencia') s", [apptId])).s)).toBe("CANCELLED_BY_PROVIDER");
      expect(await credits(plan)).toBe(1);
      id.plan2 = plan;
    });

    it("la inasistencia se marca solo tras 15 minutos y solo por el profesional", async () => {
      const { apptId } = await book(patientCtx(), id.patient, id.plan2, `${T0} + interval '6 hours'`);
      id.noShow = apptId;
      await moveTo(apptId, "interval '-10 minutes'");
      await expect(asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.mark_no_show($1)", [apptId]))).rejects.toThrow(/NO_SHOW_TOO_EARLY/);
      await moveTo(apptId, "interval '-20 minutes'");
      await expect(asUser(app, patientCtx(), (c) => c.query("SELECT clinical_core.mark_no_show($1)", [apptId]))).rejects.toThrow(/APPT_NOT_FOUND/);
      await expect(asUser(app, { userId: id.otherUser, role: "PSYCHOLOGIST" }, (c) => c.query("SELECT clinical_core.mark_no_show($1)", [apptId]))).rejects.toThrow(/APPT_NOT_FOUND/);
      await asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.mark_no_show($1)", [apptId]));
      expect(await status(apptId)).toBe("NO_SHOW");
      const used = await one<{ u: Record<string, number> }>(h.admin, "SELECT sessions_used u FROM clinical_core.care_plans WHERE id = $1", [id.plan2]);
      expect(used.u.PSYCHOTHERAPY).toBe(1);
    });
  });

  /* ------------------------------------------- Atención, liquidación y boleta */

  describe("atención, liquidación y boleta", () => {
    beforeAll(async () => {
      id.plan3 = await newPlan(id.patient, { PSYCHOTHERAPY: 2 });
      id.done = (await book(patientCtx(), id.patient, id.plan3, `${T0} + interval '7 hours'`)).apptId;
    });

    it("solo se inicia cerca del horario y por el profesional de la cita", async () => {
      await expect(asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.start_appointment($1)", [id.done]))).rejects.toThrow(/APPT_OUTSIDE_WINDOW/);
      await moveTo(id.done, "interval '10 minutes'");
      await expect(asUser(app, { userId: id.otherUser, role: "PSYCHOLOGIST" }, (c) => c.query("SELECT clinical_core.start_appointment($1)", [id.done]))).rejects.toThrow(/APPT_NOT_FOUND/);
      await expect(asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.complete_appointment($1)", [id.done]))).rejects.toThrow(/APPT_NOT_IN_PROGRESS/);
      await asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.start_appointment($1)", [id.done]));
      await asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.complete_appointment($1)", [id.done]));
      expect(await status(id.done)).toBe("COMPLETED");
    });

    it("sin consentimiento firmado la atención no comienza", async () => {
      const u = await newUser("Sin consentimiento", "PATIENT");
      const p = await newPatient({ userId: u });
      const plan = await newPlan(p, { PSYCHOTHERAPY: 1 });
      const { apptId } = await book({ userId: u, role: "PATIENT" }, p, plan, `${T0} + interval '3 hours'`);
      await moveTo(apptId, "interval '5 minutes'");
      await expect(asUser(app, clinCtx(), (c) => c.query("SELECT clinical_core.start_appointment($1)", [apptId]))).rejects.toThrow(/CONSENT_REQUIRED/);
    });

    const settle = (ctx: { userId: string; role: string }, appt: string, net = 100_000) =>
      asUser(app, ctx, async (c) => (await one<{ id: string }>(c,
        "SELECT billing.record_settlement($1, $2, 65, 68, 70, 16, 0) id", [appt, net])).id);

    it("liquida con el porcentaje del nivel y la retención del régimen, una sola vez", async () => {
      const first = await settle(clinCtx(), id.done);
      expect(await settle(clinCtx(), id.done)).toBe(first);
      const line = await one<Record<string, unknown>>(h.admin, "SELECT * FROM billing.specialist_settlement_lines WHERE id = $1", [first]);
      expect(line).toMatchObject({ net_collected_clp: 100_000, gross_fee_clp: 65_000, retention_clp: 10_400, net_payable_clp: 54_600, is_no_show: false });

      await h.admin.query("UPDATE billing.specialist_finance_profiles SET merit_level = 'SENIOR', tax_regime = 'PROFESSIONAL_SOCIETY' WHERE practitioner_id = $1", [id.clin]);
      const ns = await settle(clinCtx(), id.noShow);
      const l2 = await one<Record<string, unknown>>(h.admin, "SELECT * FROM billing.specialist_settlement_lines WHERE id = $1", [ns]);
      expect(l2).toMatchObject({ gross_fee_clp: 68_000, retention_clp: 0, net_payable_clp: 68_000, is_no_show: true });
    });

    it("no liquida citas no ejecutadas ni de otro profesional", async () => {
      const { apptId } = await book(patientCtx(), id.patient, id.plan3, `${T0} + interval '6 hours 50 minutes'`);
      await expect(settle(clinCtx(), apptId)).rejects.toThrow(/SETTLE_NOT_BILLABLE/);
      await expect(settle({ userId: id.otherUser, role: "PSYCHOLOGIST" }, id.done)).rejects.toThrow(/SETTLE_FORBIDDEN/);
      await expect(settle(patientCtx(), id.done)).rejects.toThrow(/SETTLE_FORBIDDEN/);
    });

    it("el profesional no puede editar su billetera", async () => {
      const r = await asUser(app, clinCtx(), (c) => c.query("UPDATE billing.specialist_finance_profiles SET merit_level = 'LEADER' WHERE practitioner_id = $1", [id.clin]));
      expect(r.rowCount).toBe(0);
    });

    it("encola una boleta exenta por sesión realizada, idempotente", async () => {
      const q = (appt: string) => asUser(app, clinCtx(), async (c) =>
        (await one<{ id: string }>(c, "SELECT billing.queue_session_boleta($1, 43750, 'Psicoterapia, sesión 1') id", [appt])).id);
      const b = await q(id.done);
      expect(await q(id.done)).toBe(b);
      const doc = await one<Record<string, unknown>>(h.admin, "SELECT dte_type, status, exempt_clp, total_clp FROM billing.dte_documents WHERE id = $1", [b]);
      expect(doc).toEqual({ dte_type: 41, status: "QUEUED", exempt_clp: 43_750, total_clp: 43_750 });
      await expect(q(id.noShow)).rejects.toThrow(/BOLETA_SESSION_NOT_COMPLETED/);
    });
  });

  /* ---------------------------------------------------------------- SMA */

  describe("consulta grupal MEV (SMA)", () => {
    const mevCtx = () => ({ userId: id.mevUser, role: "MEV_PHYSICIAN" });
    const members: { patient: string; appt: string }[] = [];

    beforeAll(async () => {
      id.sma = (await one<{ id: string }>(h.admin,
        "INSERT INTO clinical_core.sma_sessions (practitioner_id, starts_at, topic) VALUES ($1, now() + interval '2 days', 'Sueño') RETURNING id", [id.mev])).id;
    });

    const enroll = (patient: string, plan: string, ctx = mevCtx()) =>
      asUser(app, ctx, async (c) => {
        const appt = randomUUID();
        await c.query("SELECT clinical_core.sma_enroll($1, $2, $3, $4)", [id.sma, patient, plan, appt]);
        return appt;
      });

    it("inscribe hasta 8 personas y rechaza la novena", async () => {
      for (let i = 0; i < 9; i++) {
        const p = await newPatient({ consent: i < 2 });
        const plan = await newPlan(p, { MEV_GROUP_SMA: 2 });
        if (i < 8) members.push({ patient: p, appt: await enroll(p, plan) });
        else await expect(enroll(p, plan)).rejects.toThrow(/SMA_FULL/);
      }
      const seats = await asUser(app, patientCtx(), async (c) => (await one<{ n: number }>(c, "SELECT clinical_core.sma_seats_taken($1) n", [id.sma])).n);
      expect(Number(seats)).toBe(8);
    });

    it("es solo para personas adultas y exige crédito grupal", async () => {
      const minor = await newPatient({ birth: "2012-01-01" });
      await expect(enroll(minor, await newPlan(minor, { MEV_GROUP_SMA: 1 }))).rejects.toThrow(/SMA_ADULTS_ONLY|SMA_FULL/);
      const sma2 = (await one<{ id: string }>(h.admin,
        "INSERT INTO clinical_core.sma_sessions (practitioner_id, starts_at, topic) VALUES ($1, now() + interval '3 days', 'Actividad física') RETURNING id", [id.mev])).id;
      const adult = await newPatient();
      const noCredit = await newPlan(adult, { PSYCHOTHERAPY: 1 });
      await expect(asUser(app, mevCtx(), (c) => c.query("SELECT clinical_core.sma_enroll($1, $2, $3, $4)", [sma2, adult, noCredit, randomUUID()]))).rejects.toThrow(/BOOK_NO_CREDITS/);
      const minorPlan = await newPlan(minor, { MEV_GROUP_SMA: 1 });
      await expect(asUser(app, mevCtx(), (c) => c.query("SELECT clinical_core.sma_enroll($1, $2, $3, $4)", [sma2, minor, minorPlan, randomUUID()]))).rejects.toThrow(/SMA_ADULTS_ONLY/);
    });

    it("el cierre exige asistencia y evoluciones firmadas, y consume créditos", async () => {
      await h.admin.query("UPDATE clinical_core.sma_sessions SET starts_at = now() - interval '61 minutes' WHERE id = $1", [id.sma]);
      const close = () => asUser(app, mevCtx(), async (c) => (await c.query("SELECT * FROM clinical_core.sma_close($1)", [id.sma])).rows);
      const turn = (patient: string, action: string, ctx = mevCtx()) =>
        asUser(app, ctx, (c) => c.query("SELECT clinical_core.sma_turn($1, $2, $3)", [id.sma, patient, action]));

      await expect(turn(members[0]!.patient, "START", clinCtx())).rejects.toThrow(/SMA_FORBIDDEN/);
      await expect(turn(members[0]!.patient, "BAILAR")).rejects.toThrow(/SMA_ACTION_INVALID/);
      await turn(members[0]!.patient, "START");
      await turn(members[0]!.patient, "END");
      await turn(members[1]!.patient, "PRESENT");
      await expect(close()).rejects.toThrow(/SMA_ATTENDANCE_PENDING/);
      for (const m of members.slice(2)) await turn(m.patient, "ABSENT");
      await expect(close()).rejects.toThrow(/SMA_NOTES_PENDING/);

      for (const m of members.slice(0, 2)) {
        await h.admin.query(
          `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, appointment_id, format, status, content_enc, content_sha256)
           VALUES ($1, $2, $3, 'SMA_INDIVIDUAL', 'SIGNED', '\\x00', repeat('a', 64))`, [m.patient, id.mev, m.appt]);
      }
      const done = await close();
      expect(done.map((r) => r.appointment_id).sort()).toEqual(members.slice(0, 2).map((m) => m.appt).sort());
      expect(await status(members[0]!.appt)).toBe("COMPLETED");
      expect(await status(members[5]!.appt)).toBe("NO_SHOW");
      const used = await one<{ u: Record<string, number> }>(h.admin,
        "SELECT cp.sessions_used u FROM clinical_core.care_plans cp JOIN clinical_core.appointments a ON a.care_plan_id = cp.id WHERE a.id = $1", [members[5]!.appt]);
      expect(used.u.MEV_GROUP_SMA).toBe(1);
      await expect(close()).rejects.toThrow(/SMA_CLOSED/);
    });
  });

  /* ------------------------------------------------- Procesos programados */

  describe("procesos programados", () => {
    const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);

    it("los procesos no se ejecutan desde la aplicación", async () => {
      await expect(asUser(app, { userId: id.directorUser, role: "MEDICAL_DIRECTOR" }, (c) =>
        c.query("SELECT * FROM clinical_core.claim_appointment_reminders('REMIND_48H', interval '47 hours', interval '48 hours')"))).rejects.toThrow(/permission denied/);
      await expect(asUser(jobs, { role: "ADMIN" }, (c) =>
        c.query("SELECT * FROM clinical_core.claim_inactive_patients(12)"))).rejects.toThrow(/JOBS_ONLY/);
    });

    it("sin rol válido ctx_is responde false (nunca NULL) y los controles se cumplen", async () => {
      const r = await asUser(app, { role: "ADMIN" }, async (c) => one<{ v: boolean | null }>(c, "SELECT platform.ctx_is('ADMIN') v"));
      expect(r.v).toBe(false);
      await expect(asUser(app, { role: "PSYCHOLOGIST" }, (c) => c.query(
        "SELECT * FROM clinical_core.reserve_ring_fence_slot('2027-05-01', 'FOLLOWUP', $1, NULL)", [id.patient]))).rejects.toThrow();
    });

    it("reclama cada recordatorio una sola vez", async () => {
      const plan = await newPlan(id.patient, { PSYCHOTHERAPY: 1 });
      const { apptId } = await book(patientCtx(), id.patient, plan, `${T0} + interval '5 hours'`);
      await moveTo(apptId, "interval '47 hours 30 minutes'");
      const claim = () => sys(async (c) => (await c.query(
        "SELECT * FROM clinical_core.claim_appointment_reminders('REMIND_48H', interval '47 hours', interval '48 hours')")).rows);
      const first = await claim();
      expect(first.map((r) => r.appointment_id)).toContain(apptId);
      expect((await claim()).map((r) => r.appointment_id)).not.toContain(apptId);
      const contacts = await sys(async (c) => (await c.query("SELECT * FROM clinical_core.patient_contacts($1)", [id.patient])).rows);
      expect(contacts.map((r) => r.user_id)).toEqual([id.patientUser]);
      id.romAppt = apptId;
    });

    it("envía ROM antes de las sesiones 1, 5 y 9, sin duplicar", async () => {
      await moveTo(id.romAppt, "interval '20 hours'");
      const dispatch = () => sys(async (c) => (await c.query(
        "SELECT * FROM clinical_core.rom_dispatch_due(24, ARRAY[1,5,9], ARRAY['PHQ9','GAD7'])")).rows);
      const rows = (await dispatch()).filter((r) => r.patient_id === id.patient);
      expect(rows.map((r) => r.instrument).sort()).toEqual(["GAD7", "PHQ9"]);
      expect(rows.every((r) => r.session_number === 1)).toBe(true);
      expect((await dispatch()).filter((r) => r.patient_id === id.patient)).toHaveLength(0);
    });

    it("alerta una sola vez por plan sin reservas en 12 días", async () => {
      const p = await newPatient();
      const plan = await newPlan(p, { PSYCHOTHERAPY: 4 });
      await h.admin.query("UPDATE clinical_core.care_plans SET started_at = now() - interval '13 days' WHERE id = $1", [plan]);
      const claim = () => sys(async (c) => (await c.query("SELECT * FROM clinical_core.claim_inactive_patients(12)")).rows);
      expect((await claim()).map((r) => r.care_plan_id)).toContain(plan);
      expect((await claim()).map((r) => r.care_plan_id)).not.toContain(plan);
    });
  });

  /* ------------------------------------------- Telemetría, alertas y ARCOP */

  describe("telemetría, alertas y ARCOP", () => {
    it("la telemetría solo se registra sobre citas propias y no se edita", async () => {
      const ins = (ctx: { userId: string; role: string }) => asUser(app, ctx, (c) => c.query(
        `INSERT INTO clinical_core.call_quality_telemetry (appointment_id, bitrate_kbps, packet_loss_pct, rtt_ms, participant)
         VALUES ($1, 900, 1.5, 120, 'PATIENT')`, [id.done]));
      await ins(patientCtx());
      await expect(ins({ userId: id.strangerUser, role: "PATIENT" })).rejects.toThrow(/row-level security/);
      await expect(asUser(app, patientCtx(), (c) => c.query("UPDATE clinical_core.call_quality_telemetry SET rtt_ms = 1"))).rejects.toThrow(/permission denied/);
      const seen = await asUser(app, clinCtx(), async (c) => (await c.query("SELECT 1 FROM clinical_core.call_quality_telemetry")).rowCount);
      expect(seen).toBe(1);
    });

    it("las alertas solo avanzan de estado y no se reescriben", async () => {
      const a = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.early_warning_alerts (patient_id, reason, instrument, current) VALUES ($1, 'PHQ-9 ítem 9', 'PHQ9', 18) RETURNING id`, [id.patient])).id;
      await expect(h.admin.query("UPDATE clinical_core.early_warning_alerts SET current = 2 WHERE id = $1", [a])).rejects.toThrow(/ALERT_IMMUTABLE/);
      await h.admin.query("UPDATE clinical_core.early_warning_alerts SET status = 'ACKNOWLEDGED' WHERE id = $1", [a]);
      await expect(h.admin.query("UPDATE clinical_core.early_warning_alerts SET status = 'OPEN' WHERE id = $1", [a])).rejects.toThrow(/ALERT_TRANSITION_INVALID/);
      await h.admin.query("UPDATE clinical_core.early_warning_alerts SET status = 'RESOLVED' WHERE id = $1", [a]);
      const r = await one<{ ack_at: Date | null }>(h.admin, "SELECT ack_at FROM clinical_core.early_warning_alerts WHERE id = $1", [a]);
      expect(r.ack_at).not.toBeNull();
    });

    it("solo el director médico responde ARCOP y no cambia el tipo", async () => {
      const r = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.arcop_requests (patient_id, kind, due_at) VALUES ($1, 'ACCESS', now() + interval '30 days') RETURNING id`, [id.patient])).id;
      const upd = (ctx: { userId: string; role: string }, sql: string) => asUser(app, ctx, (c) => c.query(sql, [r]));
      await expect(upd(patientCtx(), "UPDATE clinical_core.arcop_requests SET status = 'FULFILLED' WHERE id = $1")).rejects.toThrow(/ARCOP_UPDATE_FORBIDDEN|permission denied/);
      const dir = { userId: id.directorUser, role: "MEDICAL_DIRECTOR" };
      await expect(upd(dir, "UPDATE clinical_core.arcop_requests SET kind = 'CANCELLATION' WHERE id = $1")).rejects.toThrow(/ARCOP_IMMUTABLE_FIELDS/);
      await upd(dir, "UPDATE clinical_core.arcop_requests SET status = 'FULFILLED', response_note = 'Adjuntamos su ficha' WHERE id = $1");
      const row = await one<{ fulfilled_at: Date | null; fulfilled_by: string | null }>(h.admin, "SELECT fulfilled_at, fulfilled_by FROM clinical_core.arcop_requests WHERE id = $1", [r]);
      expect(row.fulfilled_at).not.toBeNull();
      expect(row.fulfilled_by).toBe(id.directorUser);
    });
  });

  /* ------------------------------------------------------ Profesionales */

  describe("profesionales y directorio", () => {
    it("un profesional no puede habilitarse para recetar ni fijar su RNPI", async () => {
      const r = await asUser(app, { userId: id.otherUser, role: "PSYCHOLOGIST" }, (c) => c.query(
        "UPDATE clinical_core.practitioners SET can_prescribe = true, rnpi_verified_at = now() WHERE id = $1", [id.other]));
      expect(r.rowCount).toBe(0);
      const p = await one<{ can_prescribe: boolean; rnpi_verified_at: Date | null }>(h.admin, "SELECT can_prescribe, rnpi_verified_at FROM clinical_core.practitioners WHERE id = $1", [id.other]);
      expect(p).toEqual({ can_prescribe: false, rnpi_verified_at: null });
    });

    it("el directorio entrega nombre y RNPI verificado, sin datos de contacto", async () => {
      const rows = await asUser(app, patientCtx(), async (c) => (await c.query("SELECT * FROM clinical_core.practitioner_directory()")).rows);
      const clin = rows.find((r) => r.id === id.clin);
      const other = rows.find((r) => r.id === id.other);
      expect(clin).toMatchObject({ display_name: "Daniela Psicóloga", rnpi_verified: true });
      expect(clin!.rnpi_number).toMatch(/^RNPI-/);
      expect(other).toMatchObject({ rnpi_verified: false, rnpi_number: null });
      expect(Object.keys(clin!)).not.toContain("email");
      const anon = await asUser(app, { role: "PATIENT" }, async (c) => (await c.query("SELECT * FROM clinical_core.practitioner_directory()")).rowCount);
      expect(anon).toBe(0);
    });

    it("con lista incluye profesionales inactivos (autoría de evoluciones antiguas)", async () => {
      await h.admin.query("UPDATE clinical_core.practitioners SET is_active = false WHERE id = $1", [id.other]);
      const all = await asUser(app, clinCtx(), async (c) => (await c.query("SELECT id FROM clinical_core.practitioner_directory()")).rows.map((r) => r.id));
      expect(all).not.toContain(id.other);
      const listed = await asUser(app, clinCtx(), async (c) => (await c.query("SELECT id FROM clinical_core.practitioner_directory($1)", [[id.other]])).rows.map((r) => r.id));
      expect(listed).toEqual([id.other]);
    });

    it("un borrador solo lo descarta su autor", async () => {
      const n = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, content_enc, content_sha256)
         VALUES ($1, $2, 'SOAP', '\\x01', repeat('c', 64)) RETURNING id`, [id.patient, id.clin])).id;
      const discard = (ctx: { userId: string; role: string }) => asUser(app, ctx, async (c) => (await one<{ ok: boolean }>(c, "SELECT clinical_core.discard_draft_note($1) ok", [n])).ok);
      expect(await discard({ userId: id.mevUser, role: "MEV_PHYSICIAN" })).toBe(false);
      expect(await discard(clinCtx())).toBe(true);
    });
  });
});
