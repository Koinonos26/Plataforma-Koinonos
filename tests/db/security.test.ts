/**
 * Pruebas de las reglas críticas que viven en PostgreSQL:
 * RLS de la ficha clínica, inmutabilidad DS 41, cadena WORM de auditoría,
 * consentimiento previo, receta con RNPI, ring-fencing concurrente,
 * k-anonimato IDOK-42, aislamiento de org_anonymous y bolsas PAE.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Seguridad de base de datos", () => {
  let h: Harness;
  let app: pg.Client;
  const id: Record<string, string> = {};

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    const r = await c.query(sql, params);
    return r.rows[0] as T;
  }

  async function newUser(name: string, role: string, orgId: string | null = null): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id`,
      [`${name}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)`,
      [u.id, role, orgId]);
    return u.id;
  }

  async function newPractitioner(userId: string, opts: { canPrescribe?: boolean; rnpi?: boolean } = {}) {
    const p = await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.practitioners (user_id, rnpi_number, rnpi_verified_at, profession, specialties, can_prescribe)
       VALUES ($1, $2, $3, 'Psiquiatría', '{}', $4) RETURNING id`,
      [userId, opts.rnpi ? `RNPI-${userId.slice(0, 6)}` : null, opts.rnpi ? new Date() : null, opts.canPrescribe ?? false]);
    return p.id;
  }

  async function newPatient(birth = "1990-01-01") {
    const p = await one<{ id: string }>(h.admin,
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), '\\x00', $1, 'FONASA', now()) RETURNING id`,
      [birth]);
    return p.id;
  }

  beforeAll(async () => {
    h = await createHarness();
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    app = await h.connect("app");

    id.clinUser = await newUser("clinico", "PSYCHIATRIST");
    id.clin = await newPractitioner(id.clinUser, { canPrescribe: true, rnpi: true });
    id.otherClinUser = await newUser("otro", "PSYCHOLOGIST");
    id.otherClin = await newPractitioner(id.otherClinUser);
    id.noRnpiUser = await newUser("sinrnpi", "PSYCHIATRIST");
    id.noRnpi = await newPractitioner(id.noRnpiUser, { canPrescribe: true, rnpi: false });
    id.adminUser = await newUser("admin", "ADMIN");
    id.directorUser = await newUser("director", "MEDICAL_DIRECTOR");
    id.patient = await newPatient();
    id.patientUser = await newUser("paciente", "PATIENT");
    await h.admin.query("UPDATE clinical_core.patients SET user_id = $1 WHERE id = $2", [id.patientUser, id.patient]);

    await h.admin.query(
      `INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true), ($1, $3, false)`,
      [id.patient, id.clin, id.noRnpi]);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  /* ---------------------------------------------------------------- RLS */

  describe("RLS ficha clínica", () => {
    beforeAll(async () => {
      await asUser(app, { userId: id.clinUser, role: "PSYCHIATRIST" }, (c) =>
        c.query(`INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, content_enc, content_sha256)
                 VALUES ($1, $2, 'SOAP', '\\x01', repeat('a', 64))`, [id.patient, id.clin]));
    });

    const countNotes = (ctx: { userId?: string; role: string }) =>
      asUser(app, ctx, async (c) => Number((await one<{ n: string }>(c, "SELECT count(*) n FROM clinical_core.clinical_notes")).n));

    it("el clínico tratante ve la nota", async () => {
      expect(await countNotes({ userId: id.clinUser, role: "PSYCHIATRIST" })).toBe(1);
    });
    it("el director médico ve la nota", async () => {
      expect(await countNotes({ userId: id.directorUser, role: "MEDICAL_DIRECTOR" })).toBe(1);
    });
    it("un clínico sin relación de cuidado no la ve", async () => {
      expect(await countNotes({ userId: id.otherClinUser, role: "PSYCHOLOGIST" })).toBe(0);
    });
    it("ADMIN no ve notas clínicas", async () => {
      expect(await countNotes({ userId: id.adminUser, role: "ADMIN" })).toBe(0);
    });
    it("un rol suplantado (no asignado al usuario) no otorga acceso", async () => {
      expect(await countNotes({ userId: id.adminUser, role: "MEDICAL_DIRECTOR" })).toBe(0);
    });
    it("SYSTEM es rechazado si la conexión no pertenece a koinonos_jobs", async () => {
      expect(await countNotes({ role: "SYSTEM" })).toBe(0);
      const jobs = await h.connect("jobs");
      expect(await asUser(jobs, { role: "SYSTEM" }, async (c) =>
        Number((await one<{ n: string }>(c, "SELECT count(*) n FROM clinical_core.clinical_notes")).n))).toBe(1);
    });
    it("el paciente ve su ficha administrativa pero no las notas", async () => {
      const ctx = { userId: id.patientUser, role: "PATIENT" };
      expect(await countNotes(ctx)).toBe(0);
      const n = await asUser(app, ctx, async (c) =>
        Number((await one<{ n: string }>(c, "SELECT count(*) n FROM clinical_core.patients")).n));
      expect(n).toBe(1);
    });
    it("la aplicación no puede leer el esquema de auditoría sin rol AUDITOR", async () => {
      const n = await asUser(app, { userId: id.adminUser, role: "ADMIN" }, async (c) =>
        Number((await one<{ n: string }>(c, "SELECT count(*) n FROM audit_core.audit_logs")).n));
      expect(n).toBe(0);
    });
  });

  /* ------------------------------------------------- Inmutabilidad DS 41 */

  describe("Inmutabilidad de evoluciones (DS 41)", () => {
    let noteId: string;
    const clin = () => ({ userId: id.clinUser, role: "PSYCHIATRIST" });

    beforeAll(async () => {
      noteId = await asUser(app, clin(), async (c) => (await one<{ id: string }>(c,
        `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, content_enc, content_sha256)
         VALUES ($1, $2, 'SOAP', '\\x02', repeat('b', 64)) RETURNING id`, [id.patient, id.clin])).id);
    });

    it("no permite firmar a nombre de otro profesional", async () => {
      await expect(asUser(app, clin(), (c) => c.query(
        `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, content_enc, content_sha256)
         VALUES ($1, $2, 'SOAP', '\\x02', repeat('b', 64))`, [id.patient, id.noRnpi]))).rejects.toThrow(/autor/);
    });
    it("no permite adendas sobre borradores", async () => {
      await expect(asUser(app, clin(), (c) => c.query(
        `INSERT INTO clinical_core.clinical_addenda (note_id, author_id, content_enc, content_sha256)
         VALUES ($1, $2, '\\x03', repeat('c', 64))`, [noteId, id.clin]))).rejects.toThrow(/firmadas/);
    });
    it("firma la nota y luego bloquea su edición", async () => {
      await asUser(app, clin(), (c) => c.query(
        "UPDATE clinical_core.clinical_notes SET status = 'SIGNED' WHERE id = $1", [noteId]));
      const row = await one<{ signed_at: Date | null }>(h.admin, "SELECT signed_at FROM clinical_core.clinical_notes WHERE id = $1", [noteId]);
      expect(row.signed_at).not.toBeNull();
      await expect(asUser(app, clin(), (c) => c.query(
        "UPDATE clinical_core.clinical_notes SET content_enc = '\\xff' WHERE id = $1", [noteId]))).rejects.toThrow(/adenda/);
      // Ni siquiera el dueño de la base puede alterarla.
      await expect(h.admin.query("UPDATE clinical_core.clinical_notes SET content_enc = '\\xff' WHERE id = $1", [noteId]))
        .rejects.toThrow(/adenda/);
      await expect(h.admin.query("DELETE FROM clinical_core.clinical_notes WHERE id = $1", [noteId]))
        .rejects.toThrow(/eliminarse/);
    });
    it("acepta adendas firmadas y las vuelve inmutables", async () => {
      const addId = await asUser(app, clin(), async (c) => (await one<{ id: string }>(c,
        `INSERT INTO clinical_core.clinical_addenda (note_id, author_id, content_enc, content_sha256)
         VALUES ($1, $2, '\\x03', repeat('c', 64)) RETURNING id`, [noteId, id.clin])).id);
      await expect(h.admin.query("UPDATE clinical_core.clinical_addenda SET content_enc = '\\x00' WHERE id = $1", [addId]))
        .rejects.toThrow(/inmutables/);
    });
    it("fija la conservación de 15 años y bloquea borrar al paciente", async () => {
      const p = await one<{ y: number }>(h.admin,
        "SELECT extract(year FROM retention_until)::int - extract(year FROM current_date)::int AS y FROM clinical_core.patients WHERE id = $1",
        [id.patient]);
      expect(p.y).toBe(15);
      await expect(h.admin.query("DELETE FROM clinical_core.patients WHERE id = $1", [id.patient])).rejects.toThrow(/conservarse/);
    });
  });

  /* --------------------------------------------------- Consentimiento */

  describe("Consentimiento previo a la atención", () => {
    // Textos publicados por la migración 20261207000300 (uno por tipo de firmante).
    const tpl: Record<string, string> = {};
    let templateId: string;
    beforeAll(async () => {
      const { rows } = await h.admin.query("SELECT id, version FROM clinical_core.consent_templates");
      for (const r of rows) tpl[String(r.version).replace(/-\d.*$/, "")] = r.id;
      templateId = tpl.adulto!;
    });
    const templateFor = (role: string) =>
      role === "PATIENT" ? tpl.adulto : role === "LEGAL_REPRESENTATIVE" ? tpl["nna-representante"] : tpl["nna-asentimiento"];

    // Cada cita en su propio día: la agenda no admite atenciones superpuestas del mismo profesional.
    let slot = 0;
    async function appointment(patientId: string) {
      slot += 1;
      return (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, service_kind, modality, session_number, starts_at, ends_at)
         VALUES ($1, $2, 'PSYCHOTHERAPY', 'ONLINE', 1, now() - make_interval(days => $3), now() - make_interval(days => $3) + interval '50 min') RETURNING id`,
        [patientId, id.clin, slot])).id;
    }
    async function sign(patientId: string, role: string) {
      const cid = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash)
         VALUES ($1, $2, $3, repeat('e', 64)) RETURNING id`, [patientId, templateFor(role), role])).id;
      await h.admin.query(
        `UPDATE clinical_core.consents SET status = 'SIGNED', otp_hash = repeat('f', 64), signer_ip = '200.1.1.1' WHERE id = $1`, [cid]);
      return cid;
    }

    it("bloquea iniciar la sesión 1 sin consentimiento firmado", async () => {
      const p = await newPatient();
      const a = await appointment(p);
      await expect(h.admin.query("UPDATE clinical_core.appointments SET status = 'IN_PROGRESS' WHERE id = $1", [a]))
        .rejects.toThrow(/CONSENT_REQUIRED/);
      await sign(p, "PATIENT");
      await h.admin.query("UPDATE clinical_core.appointments SET status = 'IN_PROGRESS' WHERE id = $1", [a]);
    });
    it("NNA requiere firma del representante y asentimiento del menor", async () => {
      const p = await newPatient("2014-05-05");
      const a = await appointment(p);
      await sign(p, "LEGAL_REPRESENTATIVE");
      await expect(h.admin.query("UPDATE clinical_core.appointments SET status = 'IN_PROGRESS' WHERE id = $1", [a]))
        .rejects.toThrow(/CONSENT_REQUIRED/);
      await sign(p, "MINOR_ASSENT");
      await h.admin.query("UPDATE clinical_core.appointments SET status = 'IN_PROGRESS' WHERE id = $1", [a]);
    });
    it("la firma exige OTP e IP, y un consentimiento firmado solo se revoca", async () => {
      const p = await newPatient();
      const cid = (await one<{ id: string }>(h.admin,
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash)
         VALUES ($1, $2, 'PATIENT', repeat('e', 64)) RETURNING id`, [p, templateId])).id;
      await expect(h.admin.query("UPDATE clinical_core.consents SET status = 'SIGNED' WHERE id = $1", [cid])).rejects.toThrow(/OTP/);
      await h.admin.query(`UPDATE clinical_core.consents SET status='SIGNED', otp_hash=repeat('f',64), signer_ip='10.0.0.1' WHERE id=$1`, [cid]);
      await expect(h.admin.query("UPDATE clinical_core.consents SET signer_ip = '10.0.0.2' WHERE id = $1", [cid])).rejects.toThrow(/revocarse/);
      await h.admin.query("UPDATE clinical_core.consents SET status = 'REVOKED' WHERE id = $1", [cid]);
    });
    it("el texto firmado debe corresponder al firmante y a la edad del paciente", async () => {
      const adult = await newPatient();
      const minor = await newPatient("2015-03-03");
      const ins = (p: string, t: string, role: string) => h.admin.query(
        `INSERT INTO clinical_core.consents (patient_id, template_id, signer_role, signer_rut_hash)
         VALUES ($1, $2, $3, repeat('e', 64))`, [p, t, role]);
      await expect(ins(minor, tpl.adulto!, "PATIENT")).rejects.toThrow(/CONSENT_TEMPLATE_MISMATCH/);
      await expect(ins(adult, tpl["nna-representante"]!, "LEGAL_REPRESENTATIVE")).rejects.toThrow(/CONSENT_TEMPLATE_MISMATCH/);
      await expect(ins(minor, tpl["nna-representante"]!, "MINOR_ASSENT")).rejects.toThrow(/CONSENT_TEMPLATE_MISMATCH/);
      await ins(minor, tpl["nna-asentimiento"]!, "MINOR_ASSENT");
    });
    it("el hash del texto lo calcula la base, no quien publica", async () => {
      const r = await one<{ ok: boolean }>(h.admin,
        `SELECT body_sha256 = encode(sha256(convert_to(body_markdown, 'UTF8')), 'hex') AS ok
         FROM clinical_core.consent_templates WHERE version = 'adulto-1.0'`);
      expect(r.ok).toBe(true);
    });
  });

  /* ------------------------------------------------------------ Receta */

  describe("Receta electrónica", () => {
    it("rechaza a un profesional sin RNPI validado", async () => {
      await expect(asUser(app, { userId: id.noRnpiUser, role: "PSYCHIATRIST" }, (c) => c.query(
        `INSERT INTO clinical_core.prescriptions (patient_id, practitioner_id, kind, items_enc, verification_code, valid_until)
         VALUES ($1, $2, 'RETAINED', '\\x00', 'RX-1', current_date + 30)`, [id.patient, id.noRnpi]))).rejects.toThrow(/RNPI/);
    });
    it("acepta al profesional con RNPI y la receta queda inmutable", async () => {
      await asUser(app, { userId: id.clinUser, role: "PSYCHIATRIST" }, (c) => c.query(
        `INSERT INTO clinical_core.prescriptions (patient_id, practitioner_id, kind, items_enc, verification_code, valid_until)
         VALUES ($1, $2, 'RETAINED', '\\x00', 'RX-2', current_date + 30)`, [id.patient, id.clin]));
      await expect(h.admin.query("UPDATE clinical_core.prescriptions SET kind = 'SIMPLE' WHERE verification_code = 'RX-2'"))
        .rejects.toThrow(/WORM/);
    });
  });

  /* --------------------------------------------------------- Auditoría */

  describe("audit_core WORM y cadena SHA-256", () => {
    it("la cadena generada por los cambios clínicos es íntegra y sin huecos", async () => {
      const gaps = await one<{ n: string; span: string }>(h.admin,
        "SELECT count(*) n, max(seq) - min(seq) + 1 span FROM audit_core.audit_logs");
      expect(gaps.n).toBe(gaps.span);
      const n = Number((await one<{ n: string }>(h.admin, "SELECT count(*) n FROM audit_core.audit_logs")).n);
      expect(n).toBeGreaterThan(3);
      const broken = await h.admin.query("SELECT * FROM audit_core.verify_chain()");
      expect(broken.rowCount).toBe(0);
    });
    it("rechaza UPDATE, DELETE y TRUNCATE incluso al dueño", async () => {
      await expect(h.admin.query("UPDATE audit_core.audit_logs SET action = 'x'")).rejects.toThrow(/WORM/);
      await expect(h.admin.query("DELETE FROM audit_core.audit_logs")).rejects.toThrow(/WORM/);
      await expect(h.admin.query("TRUNCATE audit_core.audit_logs")).rejects.toThrow(/WORM/);
    });
    it("la aplicación no puede insertar filas directamente, solo por audit_core.append", async () => {
      await expect(asUser(app, { userId: id.adminUser, role: "ADMIN" }, (c) => c.query(
        `INSERT INTO audit_core.audit_logs (module, actor_role, action, entity_type, prev_row_hash, current_row_hash)
         VALUES ('CLINICAL','X','Y','Z', repeat('0',64), repeat('1',64))`))).rejects.toThrow(/permission denied/);
      await asUser(app, { userId: id.adminUser, role: "ADMIN" }, (c) =>
        c.query("SELECT audit_core.append('SECURITY_ACCESS', 'LOGIN', 'users', $1)", [id.adminUser]));
    });
    it("detecta manipulación si alguien desactiva los triggers", async () => {
      await h.admin.query("ALTER TABLE audit_core.audit_logs DISABLE TRIGGER audit_no_update");
      const target = Number((await one<{ s: string }>(h.admin, "SELECT seq s FROM audit_core.audit_logs ORDER BY seq OFFSET 1 LIMIT 1")).s);
      await h.admin.query("UPDATE audit_core.audit_logs SET action = 'MANIPULADO' WHERE seq = $1", [target]);
      await h.admin.query("ALTER TABLE audit_core.audit_logs ENABLE TRIGGER audit_no_update");
      const broken = await one<{ broken_seq: string }>(h.admin, "SELECT * FROM audit_core.verify_chain()");
      expect(broken).toBeDefined();
      expect(Number(broken.broken_seq)).toBe(target);
    });
  });

  /* ---------------------------------------------------- Ring-fencing IJ */

  describe("Ring-fencing Psiquiatría IJ (40 cupos)", () => {
    const month = "2027-03-01";
    let ijUser: string;

    beforeAll(async () => {
      ijUser = await newUser("psiqij", "PSYCHIATRIST_IJ");
    });

    async function reserve(c: pg.Client, partition: string, patient: string, note: string | null = null) {
      return asUser(c, { userId: ijUser, role: "PSYCHIATRIST_IJ" }, async (cc) =>
        one<{ assigned_partition: string; total_booked: number; overflow_open: boolean }>(cc,
          "SELECT * FROM clinical_core.reserve_ring_fence_slot($1, $2, $3, $4)", [month, partition, patient, note]));
    }

    it("la aplicación no puede insertar reservas sin pasar por la función", async () => {
      await expect(asUser(app, { userId: ijUser, role: "PSYCHIATRIST_IJ" }, (c) => c.query(
        "INSERT INTO clinical_core.ring_fence_bookings (month, partition, patient_id) VALUES ($1, 'FOLLOWUP', $2)",
        [month, id.patient]))).rejects.toThrow(/permission denied/);
    });

    it("INTERNAL_REF exige 2 sesiones psicológicas y resumen firmado", async () => {
      const p = await newPatient("2012-01-01");
      await expect(reserve(app, "INTERNAL_REF", p)).rejects.toThrow(/2 sesiones/);
    });

    it("respeta particiones, abre la válvula al 85% y nunca supera 40 bajo concurrencia", async () => {
      const patients = await Promise.all(Array.from({ length: 50 }, () => newPatient("2013-01-01")));
      // 16 solicitudes SCHOOL_T3 simultáneas para 12 cupos.
      // Una conexión por solicitud: cada reserva es una transacción concurrente real.
      const conns = await Promise.all(Array.from({ length: 16 }, () => h.connect("app")));
      const school = await Promise.allSettled(patients.slice(0, 16).map((p, i) => reserve(conns[i]!, "SCHOOL_T3", p)));
      expect(school.filter((r) => r.status === "fulfilled")).toHaveLength(12);
      expect(school.filter((r) => r.status === "rejected").every((r) =>
        String((r as PromiseRejectedResult).reason).includes("RING_FENCE_PARTITION_FULL"))).toBe(true);

      // 8 FOLLOWUP llenan su partición (total 20).
      for (const p of patients.slice(16, 24)) await reserve(app, "FOLLOWUP", p);

      // Simula 14 derivaciones internas válidas (total 34 = 85%).
      for (const [i, p] of patients.slice(24, 38).entries()) {
        await h.admin.query(
          `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, service_kind, modality, session_number, starts_at, ends_at, status)
           SELECT $1, $2, 'PSYCHOTHERAPY', 'ONLINE', s, now() - make_interval(days => $3 * 2 + s),
                  now() - make_interval(days => $3 * 2 + s) + interval '50 min', 'SCHEDULED' FROM generate_series(1,2) s`,
          [p, id.otherClin, i]);
        await h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id) VALUES ($1, $2)", [p, id.clin]);
        const note = (await one<{ id: string }>(h.admin,
          `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, status, content_enc, content_sha256)
           VALUES ($1, $2, 'STRUCTURED', 'SIGNED', '\\x00', repeat('a',64)) RETURNING id`, [p, id.clin])).id;
        // Las citas se completan saltando el control de consentimiento solo en la preparación del escenario.
        await h.admin.query("ALTER TABLE clinical_core.appointments DISABLE TRIGGER consent_gate");
        await h.admin.query("UPDATE clinical_core.appointments SET status = 'COMPLETED' WHERE patient_id = $1", [p]);
        await h.admin.query("ALTER TABLE clinical_core.appointments ENABLE TRIGGER consent_gate");
        const r = await reserve(app, "INTERNAL_REF", p, note);
        expect(r.assigned_partition).toBe("INTERNAL_REF");
      }
      const state = await one<{ overflow_open: boolean }>(h.admin, "SELECT overflow_open FROM clinical_core.ring_fence_months WHERE month = $1", [month]);
      expect(state.overflow_open).toBe(true);

      // Con la válvula abierta, una partición llena toma cupos libres como OVERFLOW.
      const extra = await Promise.allSettled(patients.slice(38, 50).map((p, i) => reserve(conns[i]!, "FOLLOWUP", p)));
      const ok = extra.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ assigned_partition: string }>[];
      expect(ok).toHaveLength(6);
      expect(ok.every((r) => r.value.assigned_partition === "OVERFLOW")).toBe(true);
      expect(extra.filter((r) => r.status === "rejected").every((r) =>
        String((r as PromiseRejectedResult).reason).includes("RING_FENCE_FULL"))).toBe(true);

      const total = await one<{ n: string }>(h.admin,
        "SELECT count(*) n FROM clinical_core.ring_fence_bookings WHERE month = $1 AND cancelled_at IS NULL", [month]);
      expect(Number(total.n)).toBe(40);
    });
  });

  // IDOK-42 y bolsas anónimas: ver tests/db/idok-pae.test.ts (migración 0700).

  /* ------------------------------------------------------------ Billing */

  describe("Restricciones de facturación", () => {
    it("la Fundación no puede emitir boletas tipo 41 y la NC exige referencia", async () => {
      await expect(h.admin.query(`INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, net_clp, total_clp, description)
        VALUES ('k1', 'FOUNDATION', 41, 0, 0, 'x')`)).rejects.toThrow(/dte_issuer_type/);
      await expect(h.admin.query(`INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, net_clp, total_clp, description)
        VALUES ('k2', 'SPA', 61, 100, 100, 'x')`)).rejects.toThrow(/dte_credit_note_ref/);
    });
    it("la idempotency_key impide duplicar un pago", async () => {
      const q = `INSERT INTO billing.payments (idempotency_key, gateway, amount_clp) VALUES ('pay-1', 'WEBPAY_PLUS', 39000)`;
      await h.admin.query(q);
      await expect(h.admin.query(q)).rejects.toThrow(/duplicate key/);
    });
  });
});
