/**
 * Migración 2100: alta del equipo desde Administración → Equipo.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Equipo: alta y estado de cuentas (migración 2100)", () => {
  let h: Harness;
  let svc: typeof import("../../src/modules/identity/application/team-service");
  let adminUser: string, superUser: string, psyUser: string;

  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;
  async function newUser(email: string, role: string) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email, email]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)", [u.id, role]);
    return u.id;
  }
  const admin = () => ({ userId: adminUser, role: "ADMIN" as const });
  const superAdmin = () => ({ userId: superUser, role: "SUPER_ADMIN" as const });

  beforeAll(async () => {
    h = await createHarness();
    process.env.DATABASE_URL = h.appUrl;
    svc = await import("../../src/modules/identity/application/team-service");
    adminUser = await newUser("adm-equipo@k.cl", "ADMIN");
    superUser = await newUser("super-equipo@k.cl", "SUPER_ADMIN");
    psyUser = await newUser("psi-equipo@k.cl", "PSYCHOLOGIST");
  });

  afterAll(async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    await prisma.$disconnect();
    await h?.teardown();
  });

  let newPsy: string;

  it("ADMIN registra a una psicóloga con su ficha profesional", async () => {
    newPsy = await svc.registerMember(admin(), {
      email: "Nueva.Psicologa@Gmail.com", name: "Ana Pérez", role: "PSYCHOLOGIST", rnpi: "123456", rnpiVerified: true,
      specialties: "adultos, duelo", acceptsMinors: true, canPrescribe: false,
    });
    const p = await one<{ profession: string; rnpi_number: string; verified: boolean; specialties: string[]; accepts_minors: boolean }>(
      "SELECT profession, rnpi_number, rnpi_verified_at IS NOT NULL AS verified, specialties, accepts_minors FROM clinical_core.practitioners WHERE user_id = $1", [newPsy]);
    expect(p).toEqual({ profession: "PSICOLOGIA", rnpi_number: "123456", verified: true, specialties: ["adultos", "duelo"], accepts_minors: true });
    const u = await one<{ email: string }>("SELECT email::text FROM platform.users WHERE id = $1", [newPsy]);
    expect(u.email).toBe("nueva.psicologa@gmail.com");
    const audit = await one<{ n: number }>("SELECT count(*)::int n FROM audit_core.audit_logs WHERE action = 'STAFF_REGISTERED' AND entity_id = $1", [newPsy]);
    expect(audit.n).toBe(1);
  });

  it("registrar de nuevo actualiza sin duplicar, y cambiar el número anula la verificación", async () => {
    const again = await svc.registerMember(admin(), { email: "nueva.psicologa@gmail.com", name: "Ana Pérez", role: "PSYCHOLOGIST", rnpi: "999999" });
    expect(again).toBe(newPsy);
    const r = await one<{ n: number; verified: boolean }>(
      `SELECT (SELECT count(*)::int FROM platform.user_roles WHERE user_id = $1) n,
              (SELECT rnpi_verified_at IS NOT NULL FROM clinical_core.practitioners WHERE user_id = $1) verified`, [newPsy]);
    expect(r).toEqual({ n: 1, verified: false });
  });

  it("ADMIN no puede otorgar administración ni auditoría; SUPER_ADMIN sí", async () => {
    await expect(svc.registerMember(admin(), { email: "aud@k.cl", name: "Auditor Uno", role: "AUDITOR" })).rejects.toMatchObject({ code: "SUPER_ADMIN_REQUIRED" });
    // Aunque se saltara la validación de la aplicación, la base lo rechaza.
    const { withRlsContext } = await import("../../src/lib/db/rls");
    await expect(withRlsContext(admin(), (tx) => tx.$queryRaw`SELECT platform.register_staff('x@k.cl'::citext, 'Equis Uno', 'ADMIN'::platform."UserRole")`))
      .rejects.toThrow(/SUPER_ADMIN_REQUIRED/);
    const id = await svc.registerMember(superAdmin(), { email: "aud@k.cl", name: "Auditor Uno", role: "AUDITOR" });
    expect(id).toBeTruthy();
  });

  it("valida el formulario y pide número para marcar verificado", async () => {
    await expect(svc.registerMember(admin(), { email: "no-es-correo", name: "Ana", role: "PSYCHOLOGIST" })).rejects.toMatchObject({ code: "INVALID" });
    await expect(svc.registerMember(admin(), { email: "a@k.cl", name: "Ana López", role: "PATIENT" })).rejects.toMatchObject({ code: "INVALID" });
    await expect(svc.registerMember(admin(), { email: "a@k.cl", name: "Ana López", role: "PSYCHOLOGIST", rnpiVerified: true })).rejects.toMatchObject({ code: "RNPI_REQUIRED" });
  });

  it("un profesional no puede registrar ni ver el equipo", async () => {
    const psy = { userId: psyUser, role: "PSYCHOLOGIST" as const };
    await expect(svc.registerMember(psy, { email: "b@k.cl", name: "Bea López", role: "PSYCHOLOGIST" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(svc.listTeam(psy)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lista el equipo sin pacientes y muestra si falta el segundo factor", async () => {
    const team = await svc.listTeam(admin());
    const ana = team.find((m) => m.userId === newPsy)!;
    expect(ana).toMatchObject({ displayName: "Ana Pérez", hasMfa: false, isActive: true, roles: ["PSYCHOLOGIST"] });
    expect(team.every((m) => !m.roles.includes("PATIENT"))).toBe(true);
  });

  it("desactivar cierra sesiones y apaga la ficha profesional; no sobre uno mismo ni sobre administración sin SUPER_ADMIN", async () => {
    await h.admin.query(`INSERT INTO platform.refresh_tokens (user_id, family_id, token_hash, expires_at)
                         VALUES ($1, gen_random_uuid(), repeat('a', 64), now() + interval '1 day')`, [newPsy]);
    await svc.setMemberActive(admin(), newPsy, false);
    const r = await one<{ active: boolean; pr_active: boolean; open: number }>(
      `SELECT u.is_active active, p.is_active pr_active,
              (SELECT count(*)::int FROM platform.refresh_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL) open
         FROM platform.users u JOIN clinical_core.practitioners p ON p.user_id = u.id WHERE u.id = $1`, [newPsy]);
    expect(r).toEqual({ active: false, pr_active: false, open: 0 });
    await svc.setMemberActive(admin(), newPsy, true);
    await expect(svc.setMemberActive(admin(), adminUser, false)).rejects.toMatchObject({ code: "SELF_CHANGE" });
    await expect(svc.setMemberActive(admin(), superUser, false)).rejects.toMatchObject({ code: "SUPER_ADMIN_REQUIRED" });
  });
});
