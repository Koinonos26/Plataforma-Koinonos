/**
 * Migración 1400 (agente de gestión, etapa 1): fotografía seudonimizada,
 * informe diario y permisos de platform.agent_runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Agente de gestión: informe diario (migración 1400)", () => {
  let h: Harness;
  let app: pg.Client;
  let svc: typeof import("../../src/modules/agent/application/daily-report");
  let adminUser: string, psyUser: string, patient: string;

  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;

  async function newUser(email: string, role: string) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email, email]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)", [u.id, role]);
    return u.id;
  }

  beforeAll(async () => {
    h = await createHarness();
    process.env.DATABASE_URL = h.appUrl;
    process.env.JOBS_DATABASE_URL = h.jobsUrl;
    svc = await import("../../src/modules/agent/application/daily-report");
    app = await h.connect("app");
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    adminUser = await newUser("adm-agente@k.cl", "ADMIN");
    psyUser = await newUser("psi-agente@k.cl", "PSYCHOLOGIST");
    await h.admin.query("INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}')", [psyUser]);
    patient = (await one<{ id: string }>(
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', repeat('8', 64), '\\x00', '1990-03-03', 'FONASA', now()) RETURNING id`)).id;
    await h.admin.query(
      `INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, patient_id, due_on)
       VALUES ('agente-1', 'KHIPU', 'PENDING', 50000, $1, (now() AT TIME ZONE 'America/Santiago')::date - 12), ('agente-2', 'KHIPU', 'FAILED', 30000, $1, (now() AT TIME ZONE 'America/Santiago')::date - 3),
              ('agente-3', 'KHIPU', 'PENDING', 99999, $1, (now() AT TIME ZONE 'America/Santiago')::date + 5)`, [patient]);
    await h.admin.query("INSERT INTO platform.ops_incidents (kind, detail) VALUES ('EMAIL_FAILED', 'prueba')");
    await h.admin.query("INSERT INTO clinical_core.safety_incidents (kind, patient_id) VALUES ('SUICIDE_RISK_NON_ACUTE', $1)", [patient]);
  });

  afterAll(async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    await prisma.$disconnect();
    await h?.teardown();
  });

  it("la fotografía trae conteos y códigos seudónimos, sin identificadores reales", async () => {
    const jobs = await h.connect("jobs");
    await jobs.query("BEGIN");
    await jobs.query("SELECT set_config('app.role', 'SYSTEM', true)");
    const s = (await jobs.query("SELECT platform.agent_snapshot() AS s")).rows[0].s;
    await jobs.query("COMMIT");
    expect(s.overdue_payments.count).toBe(2);
    expect(s.overdue_payments.total_clp).toBe(80000);
    expect(s.overdue_payments.oldest[0]).toMatchObject({ days_overdue: 12, amount_clp: 50000 });
    expect(s.overdue_payments.oldest[0].patient).toMatch(/^P-[0-9A-F]{6}$/);
    expect(s.open_incidents.EMAIL_FAILED.n).toBe(1);
    expect(s.safety_open.count).toBe(1);
    expect(s.practitioners_next_7d[0].code).toMatch(/^PR-[0-9A-F]{6}$/);
    const text = JSON.stringify(s);
    expect(text).not.toContain(patient);
    expect(text).not.toContain("agente@k.cl");
  });

  it("la aplicación web no puede pedir la fotografía ni escribir ejecuciones", async () => {
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id', $1, true), set_config('app.role', 'ADMIN', true)", [adminUser]);
    await expect(app.query("SELECT platform.agent_snapshot()")).rejects.toThrow();
    await app.query("ROLLBACK");
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id', $1, true), set_config('app.role', 'ADMIN', true)", [adminUser]);
    await expect(app.query("INSERT INTO platform.agent_runs (status, snapshot, started_at) VALUES ('OK', '{}', now())")).rejects.toThrow();
    await app.query("ROLLBACK");
  });

  it("sin modelo genera el informe automático y lo guarda", async () => {
    const r = await svc.runDailyReport({ model: null });
    expect(r.status).toBe("FALLBACK");
    const runs = await svc.listRuns({ userId: adminUser, role: "ADMIN" });
    expect(runs[0]!.id).toBe(r.runId);
    expect(runs[0]!.note).toBe("SIN_MODELO");
    expect(runs[0]!.reportMd).toContain("### Para hoy");
    expect(runs[0]!.reportMd).toContain("2 cobros vencidos por $80.000");
  });

  it("usa el texto del modelo y descarta uno con forma de dato personal", async () => {
    const good = { name: "falso", generate: async () => ({ text: "## Informe del día\n\n- Todo en orden.", inputTokens: 100, outputTokens: 20 }) };
    const ok = await svc.runDailyReport({ model: good });
    expect(ok.status).toBe("OK");
    const leaky = { name: "falso", generate: async () => ({ text: "## Informe\n\n- Llamar a 12.345.678-5", inputTokens: 100, outputTokens: 20 }) };
    const bad = await svc.runDailyReport({ model: leaky });
    expect(bad.status).toBe("FALLBACK");
    const runs = await svc.listRuns({ userId: adminUser, role: "ADMIN" });
    expect(runs.find((x) => x.id === bad.runId)!.note).toBe("DESCARTADO_PII_PATTERN");
    expect(runs.find((x) => x.id === ok.runId)!.inputTokens).toBe(100);
  });

  it("solo administración ve los informes", async () => {
    expect((await svc.listRuns({ userId: psyUser, role: "PSYCHOLOGIST" })).length).toBe(0);
  });
});
