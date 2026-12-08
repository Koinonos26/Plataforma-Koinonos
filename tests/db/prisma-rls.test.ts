/**
 * Verifica de punta a punta que el cliente Prisma 7 (adaptador pg) opera
 * sobre los seis esquemas y que withRlsContext aplica las políticas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Prisma + withRlsContext", () => {
  let h: Harness;
  let rls: typeof import("../../src/lib/db/rls");
  let adminUser: string;
  let clinUser: string;

  beforeAll(async () => {
    h = await createHarness();
    process.env.DATABASE_URL = h.appUrl;
    rls = await import("../../src/lib/db/rls");
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    const mk = async (email: string, role: string) => {
      const { rows } = await h.admin.query(
        "INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email, email]);
      await h.admin.query("INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)", [rows[0].id, role]);
      return rows[0].id as string;
    };
    adminUser = await mk("admin@k.cl", "ADMIN");
    clinUser = await mk("psi@k.cl", "PSYCHOLOGIST");
    const { rows: pr } = await h.admin.query(
      "INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [clinUser]);
    const { rows: pa } = await h.admin.query(
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', repeat('9', 64), '\\x00', '1985-02-02', 'ISAPRE', now()) RETURNING id`);
    await h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id) VALUES ($1, $2)", [pa[0].id, pr[0].id]);
    await h.admin.query(
      `INSERT INTO clinical_core.clinical_notes (patient_id, author_id, format, content_enc, content_sha256)
       VALUES ($1, $2, 'SOAP', '\\x00', repeat('a', 64))`, [pa[0].id, pr[0].id]);
  });

  afterAll(async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    await prisma.$disconnect();
    await h?.teardown();
  });

  it("el psicólogo tratante ve 1 nota; ADMIN ve 0", async () => {
    const asClin = await rls.withRlsContext({ userId: clinUser, role: "PSYCHOLOGIST" }, (tx) => tx.clinicalNote.count());
    const asAdmin = await rls.withRlsContext({ userId: adminUser, role: "ADMIN" }, (tx) => tx.clinicalNote.count());
    expect(asClin).toBe(1);
    expect(asAdmin).toBe(0);
  });

  it("el contexto no se filtra fuera de la transacción", async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    expect(await prisma.clinicalNote.count()).toBe(0);
  });

  it("rechaza contextos mal formados antes de tocar la base", async () => {
    await expect(rls.withRlsContext({ userId: "no-uuid", role: "ADMIN" }, (tx) => tx.user.count())).rejects.toThrow();
  });

  it("escribe en audit_core por la función append y la cadena queda íntegra", async () => {
    await rls.withRlsContext({ userId: adminUser, role: "ADMIN" }, (tx) =>
      tx.$queryRaw`SELECT audit_core.append('SECURITY_ACCESS'::audit_core."AuditModule", 'LOGIN', 'users', ${adminUser})`);
    const { rows } = await h.admin.query("SELECT * FROM audit_core.verify_chain()");
    expect(rows).toHaveLength(0);
  });
});
