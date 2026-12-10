/**
 * Migración 2200 (agente de gestión, etapa 2): propuestas en bandeja.
 * El agente propone y una persona aprueba; aprobar solo deja constancia.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Agente de gestión: propuestas (migración 2200)", () => {
  let h: Harness;
  let app: pg.Client;
  let svc: typeof import("../../src/modules/agent/application/proposals");
  let adminUser: string, admin2: string, psyUser: string, practitioner: string, calm: string, atRisk: string;

  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;

  async function newUser(email: string, role: string) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email, email]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)", [u.id, role]);
    return u.id;
  }
  async function newPatient(hash: string) {
    return (await one<{ id: string }>(
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', repeat($1, 64), '\\x00', '1990-03-03', 'FONASA', now()) RETURNING id`, [hash])).id;
  }

  beforeAll(async () => {
    h = await createHarness();
    process.env.DATABASE_URL = h.appUrl;
    process.env.JOBS_DATABASE_URL = h.jobsUrl;
    svc = await import("../../src/modules/agent/application/proposals");
    app = await h.connect("app");
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    adminUser = await newUser("adm-prop@k.cl", "ADMIN");
    admin2 = await newUser("adm2-prop@k.cl", "SUPER_ADMIN");
    psyUser = await newUser("psi-prop@k.cl", "PSYCHOLOGIST");
    practitioner = (await one<{ id: string }>(
      "INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [psyUser])).id;
    calm = await newPatient("1");
    atRisk = await newPatient("2");
    for (const [i, p] of [calm, atRisk].entries()) {
      await h.admin.query(
        `INSERT INTO clinical_core.appointments (patient_id, practitioner_id, service_kind, modality, session_number, starts_at, ends_at)
         VALUES ($1, $2, 'PSYCHOTHERAPY', 'ONLINE', 1, now() + make_interval(hours => 20 + 2 * $3::int), now() + make_interval(hours => 21 + 2 * $3::int))`,
        [p, practitioner, i]);
    }
    await h.admin.query(
      `INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, patient_id, due_on)
       VALUES ('prop-1', 'KHIPU', 'PENDING', 50000, $1, (now() AT TIME ZONE 'America/Santiago')::date - 12), ('prop-2', 'KHIPU', 'FAILED', 30000, $1, (now() AT TIME ZONE 'America/Santiago')::date - 5),
              ('prop-3', 'KHIPU', 'PENDING', 70000, $2, (now() AT TIME ZONE 'America/Santiago')::date - 9), ('prop-4', 'KHIPU', 'PENDING', 10000, $1, (now() AT TIME ZONE 'America/Santiago')::date - 1)`, [calm, atRisk]);
    await h.admin.query("INSERT INTO platform.ops_incidents (kind, detail, created_at) VALUES ('EMAIL_FAILED', 'prueba', now() - interval '30 hours')");
    await h.admin.query("INSERT INTO clinical_core.safety_incidents (kind, patient_id) VALUES ('SUICIDE_RISK_NON_ACUTE', $1)", [atRisk]);
  });

  afterAll(async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    await prisma.$disconnect();
    await h?.teardown();
  });

  const asAdmin = (userId: string, role = "ADMIN") => ({ userId, role } as never);

  it("propone acciones y nunca contacto administrativo con un paciente que tiene alerta de seguridad abierta", async () => {
    expect(await svc.generateProposals(null)).toBeGreaterThan(0);
    const rows = await svc.listProposals(asAdmin(adminUser));
    const kinds = rows.map((r) => r.kind).sort();
    expect(kinds).toEqual(["CALL_TO_CONFIRM", "PAYMENT_REMINDER", "PUBLISH_SCHEDULE", "REVIEW_INCIDENTS", "SAFETY_ASSIGNMENT_CHECK"]);
    const atRiskCode = `P-${atRisk.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
    const calmCode = `P-${calm.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
    expect(rows.every((r) => r.targetCode !== atRiskCode)).toBe(true);
    expect(rows.find((r) => r.kind === "CALL_TO_CONFIRM")!.targetCode).toBe(calmCode);
    // Un recordatorio por paciente, por su cobro más antiguo; el total incluye todos los vencidos de 3+ días.
    const pay = rows.find((r) => r.kind === "PAYMENT_REMINDER")!;
    expect(pay.title).toContain("$50.000");
    expect(pay.rationale).toContain("2 cobros vencidos por $80.000");
    const safety = rows.find((r) => r.kind === "SAFETY_ASSIGNMENT_CHECK")!;
    expect(safety.audience).toBe("CLINICAL_LEAD");
    expect(safety.targetCode).toBeNull();
    const text = JSON.stringify(rows);
    expect(text).not.toContain(calm);
    expect(text).not.toContain("prop@k.cl");
  });

  it("no repite propuestas al volver a correr", async () => {
    expect(await svc.generateProposals(null)).toBe(0);
  });

  it("una persona decide una sola vez, a su nombre, y queda en la bitácora", async () => {
    const [p] = await svc.listProposals(asAdmin(adminUser));
    await svc.decideProposal({ userId: adminUser, role: "ADMIN" }, { proposalId: p!.id, decision: "APPROVED" });
    await expect(svc.decideProposal({ userId: admin2, role: "SUPER_ADMIN" }, { proposalId: p!.id, decision: "DISCARDED" }))
      .rejects.toMatchObject({ code: "ALREADY_DECIDED" });
    const d = await one<{ decided_by: string; decision: string }>("SELECT decided_by, decision FROM platform.agent_proposal_decisions WHERE proposal_id = $1", [p!.id]);
    expect(d).toMatchObject({ decided_by: adminUser, decision: "APPROVED" });
    const audit = await one<{ n: string }>("SELECT count(*) n FROM audit_core.audit_logs WHERE action = 'AGENT_PROPOSAL_APPROVED' AND entity_id = $1", [p!.id]);
    expect(Number(audit.n)).toBe(1);
  });

  it("la base impide decidir a nombre de otro, decidir sin rol administrativo, editar o borrar", async () => {
    const rows = await svc.listProposals(asAdmin(adminUser));
    const open = rows.find((r) => !r.decision)!;
    const tryAs = async (userId: string, role: string, sql: string, params: unknown[]) => {
      await app.query("BEGIN");
      await app.query("SELECT set_config('app.user_id', $1, true), set_config('app.role', $2, true)", [userId, role]);
      try { await app.query(sql, params); } finally { await app.query("ROLLBACK"); }
    };
    const insert = "INSERT INTO platform.agent_proposal_decisions (proposal_id, decision, decided_by) VALUES ($1, 'APPROVED', $2)";
    await expect(tryAs(adminUser, "ADMIN", insert, [open.id, admin2])).rejects.toThrow();
    await expect(tryAs(psyUser, "PSYCHOLOGIST", insert, [open.id, psyUser])).rejects.toThrow();
    await expect(tryAs(adminUser, "ADMIN", "UPDATE platform.agent_proposals SET title = 'x' WHERE id = $1", [open.id])).rejects.toThrow();
    await expect(tryAs(adminUser, "ADMIN", "DELETE FROM platform.agent_proposal_decisions WHERE proposal_id = $1", [open.id])).rejects.toThrow();
    await expect(tryAs(adminUser, "ADMIN",
      "INSERT INTO platform.agent_proposals (kind, audience, title, draft_md, rationale, dedup_key, expires_at) VALUES ('PUBLISH_SCHEDULE','STAFF','x','x','x','x', now() + interval '1 day')", []))
      .rejects.toThrow();
    expect((await svc.listProposals({ userId: psyUser, role: "PSYCHOLOGIST" })).length).toBe(0);
  });

  it("una propuesta vencida ya no se puede decidir", async () => {
    const rows = await svc.listProposals(asAdmin(adminUser));
    const open = rows.find((r) => !r.decision)!;
    await h.admin.query("UPDATE platform.agent_proposals SET expires_at = now() - interval '1 minute' WHERE id = $1", [open.id]);
    await expect(svc.decideProposal({ userId: adminUser, role: "ADMIN" }, { proposalId: open.id, decision: "APPROVED" }))
      .rejects.toMatchObject({ code: "EXPIRED" });
  });
});
