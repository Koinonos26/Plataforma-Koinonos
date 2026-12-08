/**
 * Emisión real de sesión con Prisma contra la base: las funciones SQL que
 * devuelven void deben llamarse con $executeRaw (Prisma 7 no lee columnas void).
 */
import { randomUUID, randomBytes } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ADMIN_URL, createHarness, type Harness } from "./harness";
const run = ADMIN_URL ? describe : describe.skip;
run("emisión de sesión", () => {
  let h: Harness;
  beforeAll(async () => { h = await createHarness(); });
  afterAll(async () => { await h?.teardown(); });
  it("Google: el equipo pasa a activar su código y la sesión se emite con segundo factor", async () => {
    const uid = randomUUID();
    await h.admin.query("SELECT set_config('app.role','SYSTEM',false)");
    await h.admin.query(`INSERT INTO platform.users (id,email,password_hash,display_name,phone_e164,updated_at) VALUES ($1,$2,NULL,'Admin','+56900000000',now())`, [uid, `${uid}@g.cl`]);
    await h.admin.query(`INSERT INTO platform.user_roles (user_id, role) VALUES ($1,'ADMIN')`, [uid]);
    process.env.DATABASE_URL = h.appUrl;
    process.env.APP_ENV = "staging"; process.env.HASH_PEPPER_BASE64 = randomBytes(32).toString("base64");
    process.env.JWT_SIGNING_KEY_BASE64 = randomBytes(32).toString("base64");
    process.env.LOCAL_DATA_KEY_BASE64 = randomBytes(32).toString("base64");
    const { authService } = await import("@/modules/identity/application/auth-service");
    let err: unknown;
    try {
      const meta = { ip: "1.2.3.4", userAgent: "ua" };
      const r = await authService().afterPrimaryFactor(uid, ["ADMIN"], "Admin", [], ["google"], meta);
      expect(r.kind).toBe("mfa_enroll");
      const s = await authService().issueSession(uid, ["ADMIN"], "Admin", ["google", "otp"], meta);
      expect(s.claims.role).toBe("ADMIN");

      const p = await authService().registerWithGoogle("Nueva.Persona@Gmail.com", {
        displayName: "Nueva Persona", phone: "+56912345678", rut: "11.111.111-1", role: "PATIENT", acceptPrivacy: true,
      }, meta);
      expect(p.claims.role).toBe("PATIENT");
      expect(p.claims.amr).toEqual(["google"]);
      const row = (await h.admin.query("SELECT password_hash FROM platform.users WHERE email = 'nueva.persona@gmail.com'")).rows[0];
      expect(row.password_hash).toBeNull();

      // Modo presentación: solo cuentas de demostración conocidas.
      await h.admin.query(`INSERT INTO platform.users (email,password_hash,display_name,phone_e164,updated_at) VALUES ('paciente1@demo.koinonos.cl',NULL,'Paciente Demo 1','+56900000000',now())`);
      await h.admin.query(`INSERT INTO platform.user_roles (user_id, role) SELECT id,'PATIENT' FROM platform.users WHERE email='paciente1@demo.koinonos.cl'`);
      const { findDemoUser } = await import("@/modules/identity/application/presentation");
      expect((await findDemoUser("paciente1"))?.roles).toEqual(["PATIENT"]);
      expect(await findDemoUser("nueva.persona")).toBeNull();
    } catch (e) { err = e; console.error("ERROR:", e); }
    expect(err).toBeUndefined();
  });
});
