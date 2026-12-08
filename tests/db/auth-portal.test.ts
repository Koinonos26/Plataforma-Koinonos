/**
 * Pruebas de la Fase 2 en PostgreSQL: autoregistro, refresh tokens con
 * detección de reutilización, OTP con bloqueo, rate limit, triaje anónimo,
 * registro de pacientes (adulto y menor), rom_submit y custodia ARCOP.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;
const hex = (s: string) => s.padEnd(64, "0").slice(0, 64);

run("Fase 2: autenticación y portal paciente en la base", () => {
  let h: Harness;
  let app: pg.Client;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    return (await c.query(sql, params)).rows[0] as T;
  }

  /** Autoregistro como lo hace AuthService.register. */
  async function register(role: "PATIENT" | "GUARDIAN"): Promise<string> {
    const uid = randomUUID();
    await asUser(app, { role: "PATIENT" }, (c) =>
      c.query(`SELECT platform.register_user($1, $2, 'argon2id$x', 'Persona', '+56912345678', '\\x00', $3, $4)`,
        [uid, `${uid}@test.cl`, hex(uid.replace(/-/g, "")), role]));
    return uid;
  }

  beforeAll(async () => {
    h = await createHarness();
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    app = await h.connect("app");
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ------------------------------------------------------------ registro */

  describe("register_user", () => {
    it("crea usuarios PATIENT y GUARDIAN", async () => {
      const uid = await register("GUARDIAN");
      const r = await one<{ roles: string[] }>(app, "SELECT roles FROM platform.auth_lookup($1)", [`${uid}@test.cl`]);
      expect(r.roles).toEqual(["GUARDIAN"]);
    });

    it.each(["ADMIN", "PSYCHIATRIST", "MEDICAL_DIRECTOR"])("rechaza el autoregistro con rol %s", async (role) => {
      await expect(
        asUser(app, { role: "PATIENT" }, (c) =>
          c.query(`SELECT platform.register_user($1, 'x${role}@test.cl', 'h', 'X', NULL, NULL, NULL, $2)`, [randomUUID(), role])),
      ).rejects.toThrow(/REGISTER_ROLE_FORBIDDEN/);
    });

    it("la aplicación no puede leer credenciales directamente", async () => {
      await expect(app.query("SELECT * FROM platform.refresh_tokens")).rejects.toThrow(/permission denied/);
      await expect(app.query("SELECT * FROM platform.otp_challenges")).rejects.toThrow(/permission denied/);
      await expect(app.query("SELECT * FROM platform.rate_limits")).rejects.toThrow(/permission denied/);
    });
  });

  /* ------------------------------------------------------------ refresh */

  describe("refresh tokens", () => {
    let uid: string;
    const family = randomUUID();

    beforeAll(async () => {
      uid = await register("PATIENT");
    });

    it("no emite un token para un rol no asignado", async () => {
      await expect(
        one(app, "SELECT platform.refresh_issue($1, $2, $3, 3600, 'ua', '{pwd}', 'ADMIN')", [uid, randomUUID(), hex("bad")]),
      ).rejects.toThrow(/REFRESH_ROLE_INVALID/);
    });

    it("rota el token, conserva amr y rol, y detecta la reutilización", async () => {
      await one(app, "SELECT platform.refresh_issue($1, $2, $3, 3600, 'ua', '{pwd,otp}', 'PATIENT')", [uid, family, hex("a1")]);
      const ok = await one<{ status: string; amr: string[]; active_role: string; family_id: string }>(
        app, "SELECT * FROM platform.refresh_rotate($1, $2, 3600, 'ua')", [hex("a1"), hex("a2")]);
      expect(ok).toMatchObject({ status: "OK", amr: ["pwd", "otp"], active_role: "PATIENT", family_id: family });
      expect((await one<{ a: boolean }>(app, "SELECT platform.session_is_active($1) a", [family])).a).toBe(true);

      // El token viejo vuelve a presentarse: se revoca toda la familia.
      const reuse = await one<{ status: string }>(app, "SELECT * FROM platform.refresh_rotate($1, $2, 3600, 'ua')", [hex("a1"), hex("a3")]);
      expect(reuse.status).toBe("REUSE_DETECTED");
      expect((await one<{ a: boolean }>(app, "SELECT platform.session_is_active($1) a", [family])).a).toBe(false);
      const after = await one<{ status: string }>(app, "SELECT * FROM platform.refresh_rotate($1, $2, 3600, 'ua')", [hex("a2"), hex("a4")]);
      expect(after.status).toBe("REUSE_DETECTED");
    });

    it("informa tokens inexistentes y vencidos", async () => {
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.refresh_rotate($1, $2, 3600, 'ua')", [hex("zz"), hex("zy")])).status).toBe("INVALID");
      await one(app, "SELECT platform.refresh_issue($1, $2, $3, 1, 'ua', '{pwd}', 'PATIENT')", [uid, randomUUID(), hex("e1")]);
      await h.admin.query("UPDATE platform.refresh_tokens SET expires_at = now() - interval '1 s' WHERE token_hash = $1", [hex("e1")]);
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.refresh_rotate($1, $2, 3600, 'ua')", [hex("e1"), hex("e2")])).status).toBe("EXPIRED");
    });

    it("logout revoca la familia y refresh_revoke_user todas las sesiones", async () => {
      const f2 = randomUUID();
      await one(app, "SELECT platform.refresh_issue($1, $2, $3, 3600, 'ua', '{pwd}', 'PATIENT')", [uid, f2, hex("l1")]);
      expect((await one<{ n: number }>(app, "SELECT platform.refresh_revoke_family($1) n", [hex("l1")])).n).toBe(1);
      expect((await one<{ a: boolean }>(app, "SELECT platform.session_is_active($1) a", [f2])).a).toBe(false);
      await one(app, "SELECT platform.refresh_issue($1, $2, $3, 3600, 'ua', '{pwd}', 'PATIENT')", [uid, randomUUID(), hex("l2")]);
      expect((await one<{ n: number }>(app, "SELECT platform.refresh_revoke_user($1) n", [uid])).n).toBeGreaterThanOrEqual(1);
    });
  });

  /* ------------------------------------------------------------ OTP */

  describe("otp_verify", () => {
    const subject = randomUUID();

    it("acepta el código una sola vez", async () => {
      const { id } = await one<{ id: string }>(app, "SELECT platform.otp_create('consent', $1, $2, 'CONSOLE', 300) id", [subject, hex("c1")]);
      expect(await one(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 5)", [id, subject, hex("c1")])).toEqual({ status: "OK", attempts_left: 5 });
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 5)", [id, subject, hex("c1")])).status).toBe("CONSUMED");
    });

    it("bloquea tras los intentos fallidos, aun con el código correcto", async () => {
      const { id } = await one<{ id: string }>(app, "SELECT platform.otp_create('consent', $1, $2, 'CONSOLE', 300) id", [subject, hex("c2")]);
      const statuses: string[] = [];
      for (let i = 0; i < 3; i++) {
        statuses.push((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 3)", [id, subject, hex("no")])).status);
      }
      expect(statuses).toEqual(["INVALID", "INVALID", "LOCKED"]);
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 3)", [id, subject, hex("c2")])).status).toBe("LOCKED");
    });

    it("un desafío nuevo invalida el anterior; otro propósito o sujeto no lo encuentra", async () => {
      const a = await one<{ id: string }>(app, "SELECT platform.otp_create('consent', $1, $2, 'CONSOLE', 300) id", [subject, hex("d1")]);
      await one(app, "SELECT platform.otp_create('consent', $1, $2, 'CONSOLE', 300) id", [subject, hex("d2")]);
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 5)", [a.id, subject, hex("d1")])).status).toBe("CONSUMED");
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'phone', $2, $3, 5)", [a.id, subject, hex("d1")])).status).toBe("NOT_FOUND");
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 5)", [a.id, randomUUID(), hex("d1")])).status).toBe("NOT_FOUND");
    });

    it("rechaza códigos vencidos", async () => {
      const { id } = await one<{ id: string }>(app, "SELECT platform.otp_create('consent', $1, $2, 'CONSOLE', 300) id", [subject, hex("x1")]);
      await h.admin.query("UPDATE platform.otp_challenges SET expires_at = now() - interval '1 s' WHERE id = $1", [id]);
      expect((await one<{ status: string }>(app, "SELECT * FROM platform.otp_verify($1, 'consent', $2, $3, 5)", [id, subject, hex("x1")])).status).toBe("EXPIRED");
    });
  });

  /* ------------------------------------------------------------ rate limit */

  describe("rate_limit_hit", () => {
    it("permite hasta el límite de la ventana y luego rechaza", async () => {
      const bucket = hex(randomUUID().replace(/-/g, ""));
      const res: { allowed: boolean; remaining: number }[] = [];
      for (let i = 0; i < 4; i++) res.push(await one(app, "SELECT allowed, remaining FROM platform.rate_limit_hit($1, 60, 3)", [bucket]));
      expect(res).toEqual([
        { allowed: true, remaining: 2 },
        { allowed: true, remaining: 1 },
        { allowed: true, remaining: 0 },
        { allowed: false, remaining: 0 },
      ]);
    });

    it("la purga queda reservada al rol de tareas", async () => {
      await expect(app.query("SELECT platform.rate_limit_purge(0)")).rejects.toThrow(/permission denied/);
      const jobs = await h.connect("jobs");
      expect(Number((await one<{ n: number }>(jobs, "SELECT platform.rate_limit_purge(0) n")).n)).toBeGreaterThanOrEqual(1);
    });
  });

  /* ------------------------------------------------------------ triaje anónimo */

  describe("triaje anónimo", () => {
    async function insertTriage(outcome: string, withIncident: boolean) {
      const id = randomUUID();
      const token = hex(id.replace(/-/g, ""));
      await asUser(app, { role: "PATIENT" }, async (c) => {
        await c.query(
          `INSERT INTO clinical_core.triage_sessions
             (id, patient_id, anonymous_token, consultant_type, entry_channel, answers_enc, phq4_score, outcome, light,
              recommended_plans, blocked_plans, checkout_blocked, engine_version)
           VALUES ($1, NULL, $2, 'ADULT', 'LIBRE', '\\x00', 3, $3::clinical_core."TriageOutcome", 'RED', '{}', '{}', $4, 'triage-1.0.0')`,
          [id, token, outcome, outcome === "VITAL_BLOCK"]);
        if (withIncident) {
          await c.query(
            `INSERT INTO clinical_core.safety_incidents (id, kind, triage_session_id, involves_minor, emergency_line_shown)
             VALUES ($1, 'SUICIDE_RISK_ACTIVE_PLAN', $2, false, true)`, [randomUUID(), id]);
        }
      });
      return { id, token };
    }

    it("un bloqueo vital sin incidente no puede confirmarse", async () => {
      await expect(insertTriage("VITAL_BLOCK", false)).rejects.toThrow(/VITAL_INCIDENT_REQUIRED/);
    });

    it("el visitante lee su resultado y registra el clic solo con su token", async () => {
      const t = await insertTriage("VITAL_BLOCK", true);
      const res = await asUser(app, { role: "PATIENT" }, (c) =>
        one<{ outcome: string; checkout_blocked: boolean }>(c, "SELECT * FROM clinical_core.triage_result_for_token($1, $2)", [t.id, t.token]));
      expect(res).toMatchObject({ outcome: "VITAL_BLOCK", checkout_blocked: true });
      const wrong = await asUser(app, { role: "PATIENT" }, (c) =>
        c.query("SELECT * FROM clinical_core.triage_result_for_token($1, $2)", [t.id, hex("otro")]));
      expect(wrong.rowCount).toBe(0);

      expect((await asUser(app, { role: "PATIENT" }, (c) =>
        one<{ ok: boolean }>(c, "SELECT clinical_core.triage_record_emergency_click($1, $2, '*4141') ok", [t.id, hex("otro")]))).ok).toBe(false);
      expect((await asUser(app, { role: "PATIENT" }, (c) =>
        one<{ ok: boolean }>(c, "SELECT clinical_core.triage_record_emergency_click($1, $2, '*4141') ok", [t.id, t.token]))).ok).toBe(true);
      const inc = await one<{ emergency_line_clicked: string }>(h.admin,
        "SELECT emergency_line_clicked FROM clinical_core.safety_incidents WHERE triage_session_id = $1", [t.id]);
      expect(inc.emergency_line_clicked).toBe("*4141");
    });

    it("el visitante anónimo no puede leer triajes por SELECT directo", async () => {
      await insertTriage("STANDARD", false);
      const r = await asUser(app, { role: "PATIENT" }, (c) => c.query("SELECT id FROM clinical_core.triage_sessions"));
      expect(r.rowCount).toBe(0);
    });

    it("el paciente reclama su triaje una sola vez; otro usuario no puede", async () => {
      const t = await insertTriage("STANDARD", false);
      const uid = await register("PATIENT");
      const pid = randomUUID();
      await asUser(app, { userId: uid, role: "PATIENT" }, (c) =>
        c.query(`SELECT clinical_core.register_adult_patient($1, '\\x00', $2, '\\x00', '1990-05-05', 'FONASA', NULL, NULL, NULL)`, [pid, hex(pid.replace(/-/g, ""))]));

      const stranger = await register("PATIENT");
      await expect(asUser(app, { userId: stranger, role: "PATIENT" }, (c) =>
        c.query("SELECT clinical_core.triage_claim($1, $2, $3)", [t.id, t.token, pid]))).rejects.toThrow(/TRIAGE_CLAIM_FORBIDDEN/);

      const claim = () => asUser(app, { userId: uid, role: "PATIENT" }, (c) =>
        one<{ ok: boolean }>(c, "SELECT clinical_core.triage_claim($1, $2, $3) ok", [t.id, t.token, pid]));
      expect((await claim()).ok).toBe(true);
      expect((await claim()).ok).toBe(false);
      const row = await one<{ patient_id: string; anonymous_token: string | null }>(h.admin,
        "SELECT patient_id, anonymous_token FROM clinical_core.triage_sessions WHERE id = $1", [t.id]);
      expect(row).toEqual({ patient_id: pid, anonymous_token: null });
    });
  });

  /* ------------------------------------------------------------ registro de fichas */

  describe("registro de pacientes", () => {
    const adult = (uid: string, birth: string, role = "PATIENT") => {
      const pid = randomUUID();
      return asUser(app, { userId: uid, role }, (c) =>
        c.query(`SELECT clinical_core.register_adult_patient($1, '\\x00', $2, '\\x00', $3, 'ISAPRE', 'Colmena', NULL, NULL)`,
          [pid, hex(pid.replace(/-/g, "")), birth]));
    };
    const minor = (uid: string, birth: string, relationship = "MADRE", role = "GUARDIAN") => {
      const pid = randomUUID();
      return asUser(app, { userId: uid, role }, (c) =>
        c.query(`SELECT clinical_core.register_minor_patient($1, '\\x00', $2, '\\x00', $3, 'FONASA', NULL, NULL, NULL, '\\x00', $4, '\\x00', $5) id`,
          [pid, hex(pid.replace(/-/g, "")), birth, hex("rep" + pid.slice(0, 8)), relationship])).then(() => pid);
    };

    it("un adulto crea su ficha una sola vez", async () => {
      const uid = await register("PATIENT");
      await adult(uid, "1985-01-01");
      await expect(adult(uid, "1985-01-01")).rejects.toThrow(/REGISTER_PATIENT_EXISTS/);
    });

    it("un menor no puede registrarse como adulto", async () => {
      const uid = await register("PATIENT");
      await expect(adult(uid, "2015-01-01")).rejects.toThrow(/REGISTER_PATIENT_MINOR/);
    });

    it("un tutor no puede crear una ficha de adulto como si fuera propia", async () => {
      const uid = await register("GUARDIAN");
      await expect(adult(uid, "1985-01-01", "GUARDIAN")).rejects.toThrow(/REGISTER_PATIENT_FORBIDDEN/);
    });

    it("el representante registra al menor y queda vinculado como representante", async () => {
      const uid = await register("GUARDIAN");
      const pid = await minor(uid, "2014-03-03");
      const rep = await one<{ relationship: string }>(h.admin,
        "SELECT relationship FROM clinical_core.legal_representatives WHERE patient_id = $1 AND user_id = $2", [pid, uid]);
      expect(rep.relationship).toBe("MADRE");
      const visible = await asUser(app, { userId: uid, role: "GUARDIAN" }, (c) =>
        c.query("SELECT id FROM clinical_core.patients WHERE id = $1", [pid]));
      expect(visible.rowCount).toBe(1);
    });

    it("rechaza mayores de edad, relaciones no válidas y roles distintos de GUARDIAN", async () => {
      const uid = await register("GUARDIAN");
      await expect(minor(uid, "1990-01-01")).rejects.toThrow(/REGISTER_MINOR_ADULT/);
      await expect(minor(uid, "2014-01-01", "VECINO")).rejects.toThrow(/REGISTER_MINOR_RELATIONSHIP/);
      const patient = await register("PATIENT");
      await expect(minor(patient, "2014-01-01", "MADRE", "PATIENT")).rejects.toThrow(/REGISTER_MINOR_FORBIDDEN/);
    });
  });

  /* ------------------------------------------------------------ ROM y ARCOP */

  describe("rom_submit y ARCOP", () => {
    let uid: string;
    const pid = randomUUID();

    async function rom(instrument: string, session: number, status = "SENT") {
      const r = await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.rom_assessments (patient_id, instrument, session_number, status, sent_at)
         VALUES ($1, $2, $3, $4, now()) RETURNING id`, [pid, instrument, session, status]);
      return r.id;
    }
    const submit = (id: string, items: number[], who = uid) =>
      asUser(app, { userId: who, role: "PATIENT" }, (c) =>
        one<{ total: number; alerts: string[] }>(c, "SELECT * FROM clinical_core.rom_submit($1, $2::smallint[], 4, 5, 1)", [id, items]));

    beforeAll(async () => {
      uid = await register("PATIENT");
      await asUser(app, { userId: uid, role: "PATIENT" }, (c) =>
        c.query(`SELECT clinical_core.register_adult_patient($1, '\\x00', $2, '\\x00', '1980-01-01', 'FONASA', NULL, NULL, NULL)`, [pid, hex(pid.replace(/-/g, ""))]));
    });

    it("puntúa, cierra la medición y no permite responderla dos veces", async () => {
      const id = await rom("GAD7", 1);
      expect(await submit(id, [1, 1, 1, 1, 1, 1, 0])).toEqual({ total: 6, alerts: [] });
      await expect(submit(id, [0, 0, 0, 0, 0, 0, 0])).rejects.toThrow(/ROM_NOT_OPEN/);
    });

    it("valida la cantidad y el rango de respuestas", async () => {
      const id = await rom("PHQ9", 2);
      await expect(submit(id, [0, 0, 0])).rejects.toThrow(/ROM_ITEMS_INVALID/);
      await expect(submit(id, [0, 0, 0, 0, 0, 0, 0, 0, 4])).rejects.toThrow(/ROM_ITEMS_INVALID/);
    });

    it("otro paciente no puede responder la medición", async () => {
      const id = await rom("PHQ9", 3);
      const other = await register("PATIENT");
      await expect(submit(id, [0, 0, 0, 0, 0, 0, 0, 0, 0], other)).rejects.toThrow(/ROM_NOT_FOUND/);
    });

    it("ítem 9 positivo genera alerta temprana e incidente de seguridad", async () => {
      const id = await rom("PHQ9", 4);
      const r = await submit(id, [1, 1, 1, 1, 1, 1, 1, 1, 2]);
      expect(r).toEqual({ total: 10, alerts: ["PHQ9_ITEM9_POSITIVE"] });
      const inc = await one<{ n: string }>(h.admin,
        "SELECT count(*) n FROM clinical_core.safety_incidents WHERE patient_id = $1 AND kind = 'ROM_ITEM9_POSITIVE'", [pid]);
      expect(Number(inc.n)).toBe(1);
    });

    it("empeorar ≥ 4 puntos en la sesión 5 genera alerta de deterioro", async () => {
      const id = await rom("GAD7", 5);
      const r = await submit(id, [2, 2, 2, 1, 1, 1, 1]);
      expect(r).toEqual({ total: 10, alerts: ["WORSENING_DELTA"] });
      const a = await one<{ baseline: number; current: number }>(h.admin,
        "SELECT baseline, current FROM clinical_core.early_warning_alerts WHERE patient_id = $1 AND reason = 'WORSENING_DELTA'", [pid]);
      expect(a).toEqual({ baseline: 6, current: 10 });
    });

    it("el paciente no puede actualizar la medición directamente", async () => {
      const id = await rom("PHQ9", 6);
      const r = await asUser(app, { userId: uid, role: "PATIENT" }, (c) =>
        c.query("UPDATE clinical_core.rom_assessments SET total_score = 0, status = 'COMPLETED' WHERE id = $1", [id]));
      expect(r.rowCount).toBe(0);
    });

    it("la supresión de la ficha no puede cumplirse durante la custodia legal", async () => {
      await h.admin.query("UPDATE clinical_core.patients SET retention_until = current_date + 365 WHERE id = $1", [pid]);
      await expect(h.admin.query(
        `INSERT INTO clinical_core.arcop_requests (patient_id, kind, status, due_at) VALUES ($1, 'CANCELLATION', 'FULFILLED', now() + interval '30 days')`,
        [pid])).rejects.toThrow(/ARCOP_RETENTION/);
      await expect(h.admin.query(
        `INSERT INTO clinical_core.arcop_requests (patient_id, kind, due_at, created_at) VALUES ($1, 'ACCESS', now() - interval '1 day', now())`,
        [pid])).rejects.toThrow(/arcop_due_after_created/);
    });
  });
});
