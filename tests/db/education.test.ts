/**
 * Pruebas de la migración 0600: Portal C, colegios MTSS.
 *  - Segmento por matrícula; la coordinación ve solo su colegio.
 *  - Tamizaje: solo el equipo Koinonos lee la tabla; el colegio recibe el
 *    reporte con k-anonimato (fusiona cursos pequeños y suprime grupos < 5).
 *  - Protocolos: plazos fijados por la base, sin RUT, pasos en orden, bitácora
 *    inmutable y marca de plazo vencido.
 *  - Fast-Track: código emitido por el colegio que el triaje canjea una vez.
 *  - CICO con código interno y días hábiles.
 *  - Carpeta SEP con agregados y SHA-256 verificable.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { verifySepHash } from "@/modules/education/domain/sep";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Colegios MTSS (migración 0600)", () => {
  let h: Harness;
  let app: pg.Client;
  let jobs: pg.Client;
  const id = {} as Record<"coord" | "otherCoord" | "admin" | "school" | "otherSchool", string>;

  async function one<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
    const r = await c.query(sql, params);
    return r.rows[0] as T;
  }
  const sys = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(jobs, { role: "SYSTEM" }, fn);
  const coord = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.coord, role: "SCHOOL_COORD" }, fn);
  const other = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.otherCoord, role: "SCHOOL_COORD" }, fn);
  const admin = <T>(fn: (c: pg.Client) => Promise<T>) => asUser(app, { userId: id.admin, role: "ADMIN" }, fn);

  async function newUser(name: string, role: string, orgId: string | null): Promise<string> {
    const u = await one<{ id: string }>(h.admin,
      `INSERT INTO platform.users (email, display_name, phone_e164, updated_at) VALUES ($1, $2, '+56911112222', now()) RETURNING id`,
      [`${name.replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@test.cl`, name]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role, organization_id) VALUES ($1, $2, $3)`, [u.id, role, orgId]);
    return u.id;
  }
  async function newSchool(name: string, students: number): Promise<{ school: string; org: string }> {
    const org = await one<{ id: string }>(h.admin, `INSERT INTO platform.organizations (kind, name) VALUES ('SCHOOL', $1) RETURNING id`, [name]);
    const s = await one<{ id: string }>(h.admin,
      `INSERT INTO education.schools (organization_id, rbd, student_count, segment) VALUES ($1, $2, $3, 'STANDARD') RETURNING id`,
      [org.id, String(10000 + Math.floor(Math.random() * 80000)), students]);
    return { school: s.id, org: org.id };
  }

  beforeAll(async () => {
    h = await createHarness();
    app = await h.connect("app");
    jobs = await h.connect("jobs");
    const a = await newSchool("Colegio Adventista Uno", 240);
    const b = await newSchool("Colegio Adventista Dos", 820);
    id.school = a.school;
    id.otherSchool = b.school;
    id.coord = await newUser("Coordinadora Uno", "SCHOOL_COORD", a.org);
    id.otherCoord = await newUser("Coordinador Dos", "SCHOOL_COORD", b.org);
    id.admin = await newUser("Equipo Koinonos", "ADMIN", null);
  });

  afterAll(async () => {
    await h?.teardown();
  });

  it("el segmento lo fija la matrícula, no quien escribe", async () => {
    const r = await h.admin.query("SELECT id, segment FROM education.schools WHERE id = ANY($1)", [[id.school, id.otherSchool]]);
    const seg = Object.fromEntries(r.rows.map((x) => [x.id, x.segment]));
    expect(seg[id.school]).toBe("SMALL");
    expect(seg[id.otherSchool]).toBe("STANDARD");
  });

  it("la coordinación ve solo su colegio", async () => {
    const mine = await coord((c) => c.query("SELECT id FROM education.my_schools()"));
    expect(mine.rows.map((r) => r.id)).toEqual([id.school]);
    const all = await admin((c) => c.query("SELECT id FROM education.my_schools()"));
    expect(all.rows.length).toBeGreaterThanOrEqual(2);
  });

  describe("tamizaje Dual-Factor con k-anonimato", () => {
    const course = (label: string, cycle: string, n: number, troubled: number) =>
      admin((c) => c.query(
        `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health,
           vulnerable, symptomatic_but_content, troubled, internalizing_flags)
         VALUES ($1, 2027, 1, $2, $3, $4, $5, 0, 0, $6, 0)`, [id.school, label, cycle, n, n - troubled, troubled]));

    it("solo el equipo Koinonos escribe y lee la tabla; los grupos deben cuadrar", async () => {
      await course("7.° básico A", "BASICA_2", 28, 3);
      await course("8.° básico A", "BASICA_2", 3, 1);
      await course("8.° básico B", "BASICA_2", 4, 0);
      await course("1.° básico A", "BASICA_1", 2, 1);
      await expect(coord((c) => c.query(
        `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health,
           vulnerable, symptomatic_but_content, troubled, internalizing_flags) VALUES ($1, 2027, 1, 'x', 'MEDIA', 5, 5, 0, 0, 0, 0)`, [id.school])))
        .rejects.toThrow();
      expect((await coord((c) => c.query("SELECT * FROM education.screening_aggregates"))).rowCount).toBe(0);
      await expect(admin((c) => c.query(
        `INSERT INTO education.screening_aggregates (school_id, year, cut, course_label, cycle, respondents, complete_mental_health,
           vulnerable, symptomatic_but_content, troubled, internalizing_flags) VALUES ($1, 2027, 1, 'z', 'MEDIA', 10, 5, 0, 0, 0, 0)`, [id.school])))
        .rejects.toThrow(/screening_quadrants_sum/);
    });

    it("el reporte fusiona cursos pequeños por ciclo y suprime grupos con n < 5", async () => {
      const r = await coord((c) => c.query("SELECT * FROM education.screening_report($1, 2027, 1)", [id.school]));
      const labels = r.rows.map((x) => x.group_label);
      expect(labels).toContain("7.° básico A");
      expect(labels).toContain("Otros cursos — 5.° a 8.° básico");
      expect(labels.some((l: string) => l.includes("1.° a 4.°"))).toBe(false); // n = 2: suprimido
      const merged = r.rows.find((x) => x.group_label.startsWith("Otros"));
      expect(merged).toMatchObject({ merged_courses: 2, respondents: 7, troubled: 1 });
      expect(r.rows.every((x) => x.respondents >= 5)).toBe(true);
      await expect(coord((c) => c.query("SELECT * FROM education.screening_report($1, 2027, 1, 3)", [id.school]))).rejects.toThrow(/k no puede/);
    });

    it("otro colegio no puede pedir el reporte", async () => {
      await expect(other((c) => c.query("SELECT * FROM education.screening_report($1, 2027, 1)", [id.school]))).rejects.toThrow(/SCREENING_FORBIDDEN/);
      await expect(other((c) => c.query("SELECT * FROM education.screening_cuts($1)", [id.school]))).rejects.toThrow(/SCREENING_FORBIDDEN/);
    });
  });

  describe("protocolos con plazos 24 h / 48 h / 10 días", () => {
    const open = (who: typeof coord, ref = "E-2027-041", protocol = "SUICIDAL_BEHAVIOR") =>
      who((c) => one<{ id: string; opened_at: Date; due_24h_at: Date; due_48h_at: Date; due_10d_at: Date; status: string }>(c,
        `INSERT INTO education.protocol_cases (school_id, protocol, student_ref, summary, due_24h_at, due_48h_at, due_10d_at, opened_at)
         VALUES ($1, $2, $3, 'Estudiante verbaliza ideas de muerte en clases', '2000-01-01', '2000-01-01', '2000-01-01', '2000-01-01')
         RETURNING id, opened_at, due_24h_at, due_48h_at, due_10d_at, status`, [id.school, protocol, ref]));
    const step = (who: typeof coord, caseId: string, n: number) =>
      who((c) => c.query("SELECT education.complete_protocol_step($1, $2, 'Se contactó a la familia y se activó la red') s", [caseId, n]));

    it("la base fija la apertura y los plazos, aunque se envíen otros", async () => {
      const c = await open(coord);
      const h24 = (c.due_24h_at.getTime() - c.opened_at.getTime()) / 3_600_000;
      expect([h24, (c.due_48h_at.getTime() - c.opened_at.getTime()) / 3_600_000, (c.due_10d_at.getTime() - c.opened_at.getTime()) / 3_600_000])
        .toEqual([24, 48, 240]);
      expect(Math.abs(c.opened_at.getTime() - Date.now())).toBeLessThan(60_000);
      expect(c.status).toBe("OPENED");
    });

    it("no acepta un RUT como código del estudiante", async () => {
      await expect(open(coord, "12.345.678-5")).rejects.toThrow(/protocol_student_ref/);
    });

    it("pasos en orden; el paso 3 cierra; la tabla no se edita directamente", async () => {
      const c = await open(coord, "E-2027-050", "DIGITAL_VIOLENCE");
      await expect(step(coord, c.id, 2)).rejects.toThrow(/PROTOCOL_STEP_ORDER/);
      await step(coord, c.id, 1);
      await expect(step(coord, c.id, 1)).rejects.toThrow(/PROTOCOL_STEP_DONE/);
      await expect(coord((cl) => cl.query("UPDATE education.protocol_cases SET step_48h_done_at = now() WHERE id = $1", [c.id]))).rejects.toThrow(/permission denied/);
      await step(coord, c.id, 2);
      await step(coord, c.id, 3);
      const after = await one<{ status: string; closed_at: Date | null }>(h.admin, "SELECT status, closed_at FROM education.protocol_cases WHERE id = $1", [c.id]);
      expect(after.status).toBe("CLOSED");
      expect(after.closed_at).not.toBeNull();
      await expect(step(coord, c.id, 3)).rejects.toThrow(/PROTOCOL_CLOSED/);
      const actions = await coord((cl) => cl.query("SELECT step FROM education.protocol_actions WHERE case_id = $1 ORDER BY created_at", [c.id]));
      expect(actions.rows.map((a) => a.step)).toEqual([1, 2, 3]);
    });

    it("la bitácora no se edita ni se borra", async () => {
      const c = await open(coord, "E-2027-051", "ALCOHOL_DRUGS");
      await step(coord, c.id, 1);
      await expect(h.admin.query("UPDATE education.protocol_actions SET note = 'otra' WHERE case_id = $1", [c.id])).rejects.toThrow();
      await expect(h.admin.query("DELETE FROM education.protocol_actions WHERE case_id = $1", [c.id])).rejects.toThrow();
    });

    it("otro colegio no ve ni avanza el caso", async () => {
      const c = await open(coord, "E-2027-052", "DEC_TEA");
      expect((await other((cl) => cl.query("SELECT id FROM education.protocol_cases WHERE id = $1", [c.id]))).rowCount).toBe(0);
      await expect(step(other, c.id, 1)).rejects.toThrow(/PROTOCOL_NOT_FOUND/);
    });

    it("el proceso programado marca los casos con plazo vencido (solo SYSTEM)", async () => {
      const c = await open(coord, "E-2027-053", "DEC_TEA");
      await h.admin.query("SET session_replication_role = replica");
      await h.admin.query("UPDATE education.protocol_cases SET due_24h_at = now() - interval '1 hour' WHERE id = $1", [c.id]);
      await h.admin.query("SET session_replication_role = origin");
      await expect(coord((cl) => cl.query("SELECT education.mark_overdue_protocols()"))).rejects.toThrow();
      await sys((cl) => cl.query("SELECT education.mark_overdue_protocols()"));
      expect((await one<{ status: string }>(h.admin, "SELECT status FROM education.protocol_cases WHERE id = $1", [c.id])).status).toBe("OVERDUE");
      await step(coord, c.id, 1); // se registra igual, con atraso
      expect((await one<{ status: string }>(h.admin, "SELECT status FROM education.protocol_cases WHERE id = $1", [c.id])).status).toBe("IN_PROGRESS");
    });
  });

  describe("Fast-Track Tramo 3", () => {
    const triage = (code: string | null) =>
      one<{ school_referral_code: string | null }>(h.admin,
        `INSERT INTO clinical_core.triage_sessions
           (id, patient_id, anonymous_token, consultant_type, school_referral_code, entry_channel, answers_enc, phq4_score, outcome, light,
            recommended_plans, blocked_plans, checkout_blocked, engine_version)
         VALUES ($1, NULL, $2, 'MINOR_UNDER_18', $3, 'COLEGIO_ADVENTISTA', '\\x00', 3, 'STANDARD', 'YELLOW', '{}', '{}', false, 'triage-1.0.0')
         RETURNING school_referral_code`, [randomUUID(), randomUUID().replace(/-/g, ""), code]);

    it("el colegio emite un código; el triaje lo canjea una sola vez", async () => {
      const { code } = await coord((c) => one<{ code: string }>(c, "SELECT education.issue_school_referral($1) code", [id.school]));
      expect(code).toMatch(/^KF-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect((await coord((c) => one<{ ok: boolean }>(c, "SELECT education.referral_code_redeemable($1) ok", [code.toLowerCase()]))).ok).toBe(true);
      expect((await triage(code.toLowerCase())).school_referral_code).toBe(code);
      const ref = await coord((c) => one<{ status: string; redeemed_at: Date | null }>(c, "SELECT status, redeemed_at FROM education.school_referrals WHERE referral_code = $1", [code]));
      expect(ref.status).toBe("REDEEMED");
      expect((await triage(code)).school_referral_code).toBeNull();
      expect((await triage("KF-AAAA-BBBB")).school_referral_code).toBeNull();
    });

    it("solo el colegio emite sus códigos y no los edita", async () => {
      await expect(other((c) => c.query("SELECT education.issue_school_referral($1)", [id.school]))).rejects.toThrow(/REFERRAL_FORBIDDEN/);
      await expect(coord((c) => c.query("UPDATE education.school_referrals SET status = 'ISSUED'"))).rejects.toThrow(/permission denied/);
    });

    it("los códigos sin canjear vencen", async () => {
      const { code } = await coord((c) => one<{ code: string }>(c, "SELECT education.issue_school_referral($1) code", [id.school]));
      await h.admin.query("UPDATE education.school_referrals SET expires_at = now() - interval '1 minute' WHERE referral_code = $1", [code]);
      expect((await triage(code)).school_referral_code).toBeNull();
      await sys((c) => c.query("SELECT education.expire_school_referrals()"));
      expect((await one<{ status: string }>(h.admin, "SELECT status FROM education.school_referrals WHERE referral_code = $1", [code])).status).toBe("EXPIRED");
    });
  });

  describe("CICO Internalizante", () => {
    let student = "";
    const lastWeekday = () => {
      const d = new Date(new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" }) + "T12:00:00Z");
      while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    };

    it("inscribe con código interno; rechaza RUT y un segundo registro activo", async () => {
      student = (await coord((c) => one<{ id: string }>(c,
        `INSERT INTO education.cico_students (school_id, student_ref, course_label, mentor_label, started_on, created_by)
         VALUES ($1, 'E-2027-090', '6.° básico A', 'Profesora jefe', current_date - 30, $2) RETURNING id`, [id.school, id.coord]))).id;
      await expect(coord((c) => c.query(
        `INSERT INTO education.cico_students (school_id, student_ref, course_label, mentor_label) VALUES ($1, '9.876.543-2', '6A', 'Mentor')`, [id.school])))
        .rejects.toThrow();
      await expect(coord((c) => c.query(
        `INSERT INTO education.cico_students (school_id, student_ref, course_label, mentor_label) VALUES ($1, 'E-2027-090', '6A', 'Mentor')`, [id.school])))
        .rejects.toThrow(/cico_one_active/);
    });

    it("registra días hábiles hasta hoy; otro colegio no ve los registros", async () => {
      const day = lastWeekday();
      await coord((c) => c.query("INSERT INTO education.cico_points (cico_student_id, day, points_earned, points_possible) VALUES ($1, $2, 8, 10)", [student, day]));
      await expect(coord((c) => c.query("INSERT INTO education.cico_points (cico_student_id, day, points_earned, points_possible) VALUES ($1, current_date + 7, 8, 10)", [student])))
        .rejects.toThrow();
      await expect(coord((c) => c.query("INSERT INTO education.cico_points (cico_student_id, day, points_earned, points_possible) VALUES ($1, $2, 11, 10)", [student, day])))
        .rejects.toThrow();
      expect((await other((c) => c.query("SELECT * FROM education.cico_points WHERE cico_student_id = $1", [student]))).rowCount).toBe(0);
      expect((await other((c) => c.query("SELECT * FROM education.cico_students WHERE id = $1", [student]))).rowCount).toBe(0);
    });
  });

  describe("carpeta mensual PME/SEP", () => {
    it("se genera con agregados, sin códigos de estudiantes, y su SHA-256 se verifica", async () => {
      await coord((c) => c.query(
        `INSERT INTO education.training_records (school_id, title, held_at, attendees, facilitator, created_by)
         VALUES ($1, 'Primeros auxilios psicológicos para docentes', now(), 24, 'Equipo Koinonos', $2)`, [id.school, id.coord]));
      const month = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" }).slice(0, 7);
      const f = await coord((c) => one<{ folder_id: string; sha256: string; content: Record<string, unknown> }>(c,
        "SELECT * FROM education.generate_sep_folder($1, $2::date)", [id.school, `${month}-01`]));
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(verifySepHash(f.content, f.sha256)).toBe(true);
      const text = JSON.stringify(f.content);
      expect(text).not.toMatch(/E-2027-0\d\d/);
      expect(f.content).toMatchObject({ formato: "koinonos.sep.v1", mes: month, cico: { estudiantes_activos: "<5" } });
      expect((f.content.capacitaciones as unknown[]).length).toBe(1);
      expect((f.content.protocolos as { protocolo: string }[]).map((p) => p.protocolo)).toContain("SUICIDAL_BEHAVIOR");
      const stored = await coord((c) => one<{ sha256: string }>(c, "SELECT sha256 FROM education.sep_monthly_folders WHERE id = $1", [f.folder_id]));
      expect(stored.sha256).toBe(f.sha256);
    });

    it("otro colegio no la genera; nadie la escribe directamente; meses futuros no", async () => {
      await expect(other((c) => c.query("SELECT * FROM education.generate_sep_folder($1, date_trunc('month', current_date)::date)", [id.school]))).rejects.toThrow(/SEP_FORBIDDEN/);
      await expect(coord((c) => c.query("UPDATE education.sep_monthly_folders SET sha256 = repeat('0', 64)"))).rejects.toThrow(/permission denied/);
      await expect(coord((c) => c.query("SELECT * FROM education.generate_sep_folder($1, (date_trunc('month', current_date) + interval '2 months')::date)", [id.school])))
        .rejects.toThrow(/SEP_FUTURE_MONTH/);
    });

    it("queda en la bitácora de auditoría con su huella", async () => {
      const a = await h.admin.query("SELECT action, after_hash FROM audit_core.audit_logs WHERE module = 'EDUCATION' AND action = 'SEP_FOLDER_GENERATED'");
      expect(a.rowCount).toBeGreaterThanOrEqual(1);
      expect(a.rows[0].after_hash).toMatch(/^[0-9a-f]{64}$/);
    });
  });
});
