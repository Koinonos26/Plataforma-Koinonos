/**
 * Casos de uso de autenticación.
 *
 * Flujo de ingreso:
 *   1. Correo + contraseña (scrypt), con límite por cuenta y por IP.
 *   2. PATIENT / GUARDIAN: sesión inmediata (pueden activar un segundo factor).
 *      Resto de roles: token de desafío "mfa" (5 min) y luego TOTP o passkey.
 *      Si aún no tienen segundo factor, token "mfa_enroll" para crear el TOTP.
 *   3. Sesión: JWT de acceso (10 min) + refresh opaco rotativo (14 días).
 *
 * Errores hacia afuera: siempre AuthError con un código, nunca el detalle.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { withRlsContext } from "@/lib/db/rls";
import { UserRole } from "@/generated/prisma/enums";
import { fieldCipher, lookupHash, sha256Hex } from "@/lib/security/crypto";
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from "@/lib/security/password";
import {
  type AccessClaims,
  type Amr,
  signAccessToken,
  signChallengeToken,
  verifyChallengeToken,
} from "@/lib/security/jwt";
import { enforceRateLimit, PostgresRateLimiter, type RateLimiter } from "@/lib/security/rate-limit";
import { defaultRole, requiresMfa } from "@/lib/security/rbac";
import { generateTotpSecret, otpauthUri, verifyTotp } from "@/lib/security/totp";
import { refreshTtlSeconds } from "@/lib/security/cookies";
import { appendAudit } from "@/modules/audit/application/append";
import type { GoogleRegisterInput, LoginInput, RegisterInput } from "../domain/schemas";

export type AuthErrorCode =
  | "INVALID_CREDENTIALS"
  | "RATE_LIMITED"
  | "EMAIL_OR_RUT_IN_USE"
  | "MFA_INVALID"
  | "MFA_EXPIRED"
  | "SESSION_INVALID"
  | "SESSION_REUSED"
  | "ROLE_NOT_ASSIGNED";

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode, readonly resetAt?: Date) {
    super(code);
  }
}

export interface RequestMeta {
  ip: string;
  userAgent: string;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  claims: AccessClaims;
}

export type LoginResult =
  | { kind: "session"; session: SessionTokens }
  | { kind: "mfa"; challenge: string; methods: ("TOTP" | "PASSKEY")[] }
  | { kind: "mfa_enroll"; challenge: string };

const MfaChallenge = z.object({
  uid: z.uuid(),
  roles: z.array(z.enum(UserRole)).min(1),
  name: z.string(),
  amr: z.array(z.enum(["pwd", "claveunica", "google"])).min(1),
});
type MfaChallenge = z.infer<typeof MfaChallenge>;

const EnrollToken = MfaChallenge.extend({ secret: z.string().min(16) });

const MFA_CHALLENGE_TTL = 5 * 60;
const ENROLL_TTL = 10 * 60;

interface LookupRow {
  user_id: string;
  password_hash: string | null;
  is_active: boolean;
  display_name: string;
  roles: string[];
  mfa_methods: string[];
}

const ipHash = (ip: string) => lookupHash(ip, "audit:ip");

export class AuthService {
  constructor(private readonly limiter: RateLimiter = new PostgresRateLimiter(prisma.$queryRaw.bind(prisma))) {}

  /* ------------------------------------------------------------------------ */
  /* Registro                                                                  */
  /* ------------------------------------------------------------------------ */

  async register(input: RegisterInput, meta: RequestMeta): Promise<SessionTokens> {
    return this.createAccount(input, await hashPassword(input.password), ["pwd"], meta);
  }

  /** Registro con un correo ya verificado por Google: la cuenta no tiene contraseña. */
  async registerWithGoogle(email: string, input: GoogleRegisterInput, meta: RequestMeta): Promise<SessionTokens> {
    return this.createAccount({ ...input, email: email.toLowerCase() }, null, ["google"], meta);
  }

  private async createAccount(
    input: Omit<RegisterInput, "password">,
    pwHash: string | null,
    amr: ("pwd" | "google")[],
    meta: RequestMeta,
  ): Promise<SessionTokens> {
    await this.limit("register", meta.ip);
    const id = randomUUID();
    const rutHash = lookupHash(input.rut, "rut");
    const rutEnc = await fieldCipher().encrypt(input.rut, `users.rut_enc:${id}`);
    try {
      await prisma.$executeRaw`SELECT platform.register_user(
        ${id}::uuid, ${input.email}::citext, ${pwHash}, ${input.displayName}, ${input.phone},
        ${rutEnc}, ${rutHash}, ${input.role}::platform."UserRole")`;
    } catch (e) {
      if (String((e as Error).message).includes("unique") || String((e as Error).message).includes("23505")) {
        throw new AuthError("EMAIL_OR_RUT_IN_USE");
      }
      throw e;
    }
    await this.audit(id, input.role, "REGISTER", meta, { amr });
    return this.issueSession(id, [input.role], input.displayName, amr, meta);
  }

  /* ------------------------------------------------------------------------ */
  /* Ingreso                                                                   */
  /* ------------------------------------------------------------------------ */

  async login(input: LoginInput, meta: RequestMeta): Promise<LoginResult> {
    await this.limit("loginIp", meta.ip);
    await this.limit("login", input.email);

    const rows = await prisma.$queryRaw<LookupRow[]>`SELECT * FROM platform.auth_lookup(${input.email}::citext)`;
    const u = rows[0];
    // Se verifica siempre una contraseña para que el tiempo de respuesta no
    // revele si el correo existe.
    const ok = await verifyPassword(input.password, u?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!u || !ok || !u.is_active || u.roles.length === 0 || !u.password_hash) {
      throw new AuthError("INVALID_CREDENTIALS");
    }
    const roles = u.roles as UserRole[];
    return this.afterPrimaryFactor(u.user_id, roles, u.display_name, u.mfa_methods, ["pwd"], meta);
  }

  /** Paso común tras contraseña o ClaveÚnica. */
  async afterPrimaryFactor(
    userId: string,
    roles: UserRole[],
    name: string,
    mfaMethods: string[],
    amr: ("pwd" | "claveunica" | "google")[],
    meta: RequestMeta,
  ): Promise<LoginResult> {
    if (!requiresMfa(roles)) {
      return { kind: "session", session: await this.issueSession(userId, roles, name, amr, meta) };
    }
    const payload: MfaChallenge = { uid: userId, roles, name, amr };
    if (mfaMethods.length === 0) {
      return { kind: "mfa_enroll", challenge: await signChallengeToken("mfa_enroll", payload, ENROLL_TTL) };
    }
    return {
      kind: "mfa",
      challenge: await signChallengeToken("mfa", payload, MFA_CHALLENGE_TTL),
      methods: mfaMethods.filter((m): m is "TOTP" | "PASSKEY" => m === "TOTP" || m === "PASSKEY"),
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Segundo factor: TOTP                                                      */
  /* ------------------------------------------------------------------------ */

  async verifyMfaChallenge(token: string | undefined): Promise<MfaChallenge> {
    const c = await verifyChallengeToken("mfa", token, MfaChallenge);
    if (!c) throw new AuthError("MFA_EXPIRED");
    return c;
  }

  async completeTotp(challengeToken: string | undefined, code: string, meta: RequestMeta): Promise<SessionTokens> {
    const c = await this.verifyMfaChallenge(challengeToken);
    await this.limit("mfa", c.uid);
    const role = defaultRole(c.roles)!;
    const accepted = await withRlsContext({ userId: c.uid, role }, async (tx) => {
      const factors = await tx.mfaFactor.findMany({ where: { userId: c.uid, method: "TOTP" } });
      for (const f of factors) {
        const secret = await fieldCipher().decryptString(f.secretEnc, `mfa_factors.secret_enc:${c.uid}`);
        // signCount guarda el último paso TOTP aceptado: impide reutilizar un código.
        const step = verifyTotp(code, secret, { lastUsedStep: f.signCount || null });
        if (step !== null) {
          const upd = await tx.mfaFactor.updateMany({
            where: { id: f.id, signCount: f.signCount },
            data: { signCount: step, lastUsedAt: new Date() },
          });
          return upd.count === 1;
        }
      }
      return false;
    });
    if (!accepted) {
      await this.audit(c.uid, role, "MFA_FAILED", meta);
      throw new AuthError("MFA_INVALID");
    }
    return this.issueSession(c.uid, c.roles, c.name, [...c.amr, "otp"], meta);
  }

  /** Inicia el enrolamiento TOTP: devuelve el secreto y un token que lo transporta firmado. */
  async startTotpEnrollment(
    source: { kind: "mfa_enroll"; token: string | undefined } | { kind: "session"; claims: AccessClaims },
  ): Promise<{ enrollToken: string; secret: string; otpauth: string }> {
    let base: MfaChallenge;
    if (source.kind === "mfa_enroll") {
      const c = await verifyChallengeToken("mfa_enroll", source.token, MfaChallenge);
      if (!c) throw new AuthError("MFA_EXPIRED");
      base = c;
    } else {
      base = { uid: source.claims.sub, roles: source.claims.roles, name: source.claims.name, amr: ["pwd"] };
    }
    const secret = generateTotpSecret();
    const enrollToken = await signChallengeToken("mfa_enroll", { ...base, secret }, ENROLL_TTL);
    return { enrollToken, secret, otpauth: otpauthUri(secret, base.name || "cuenta") };
  }

  /** Confirma el enrolamiento con el primer código y entrega la sesión con amr otp. */
  async confirmTotpEnrollment(enrollToken: string | undefined, code: string, meta: RequestMeta): Promise<SessionTokens> {
    const t = await verifyChallengeToken("mfa_enroll", enrollToken, EnrollToken);
    if (!t) throw new AuthError("MFA_EXPIRED");
    await this.limit("mfa", t.uid);
    const step = verifyTotp(code, t.secret);
    if (step === null) throw new AuthError("MFA_INVALID");
    const role = defaultRole(t.roles)!;
    await withRlsContext({ userId: t.uid, role }, async (tx) => {
      const secretEnc = await fieldCipher().encrypt(t.secret, `mfa_factors.secret_enc:${t.uid}`);
      await tx.mfaFactor.create({
        data: { userId: t.uid, method: "TOTP", secretEnc, signCount: step, label: "App autenticadora", lastUsedAt: new Date() },
        select: { id: true },
      });
      await appendAudit(tx, {
        module: "SECURITY_ACCESS",
        action: "MFA_ENROLLED",
        entityType: "user",
        entityId: t.uid,
        metadata: { method: "TOTP" },
        ipHash: ipHash(meta.ip),
      });
    });
    return this.issueSession(t.uid, t.roles, t.name, [...t.amr, "otp"], meta);
  }

  /* ------------------------------------------------------------------------ */
  /* Sesión                                                                    */
  /* ------------------------------------------------------------------------ */

  async issueSession(
    userId: string,
    roles: UserRole[],
    name: string,
    amr: Amr[],
    meta: RequestMeta,
    requestedRole?: UserRole,
  ): Promise<SessionTokens> {
    const role = requestedRole && roles.includes(requestedRole) ? requestedRole : defaultRole(roles);
    if (!role) throw new AuthError("ROLE_NOT_ASSIGNED");
    if (requiresMfa([role]) && !amr.some((a) => a === "otp" || a === "hwk")) {
      // Defensa en profundidad: ningún camino entrega un rol con MFA obligatorio sin segundo factor.
      throw new AuthError("MFA_INVALID");
    }
    const familyId = randomUUID();
    const refreshToken = randomBytes(32).toString("base64url");
    await prisma.$executeRaw`SELECT platform.refresh_issue(
      ${userId}::uuid, ${familyId}::uuid, ${sha256Hex(refreshToken)}, ${refreshTtlSeconds()}::int,
      ${meta.userAgent}, ${amr}::text[], ${role})`;
    await prisma.$executeRaw`SELECT platform.auth_mark_login(${userId}::uuid)`;
    const claims: AccessClaims = { sub: userId, role, roles, sid: familyId, amr, name: name.slice(0, 120) };
    await this.audit(userId, role, "LOGIN", meta, { amr });
    return { accessToken: await signAccessToken(claims), refreshToken, claims };
  }

  /** Canjea el refresh token. Reutilizarlo revoca toda la sesión. */
  async refresh(refreshToken: string | undefined, meta: RequestMeta): Promise<SessionTokens> {
    if (!refreshToken || refreshToken.length > 200) throw new AuthError("SESSION_INVALID");
    await this.limit("refresh", meta.ip);
    const next = randomBytes(32).toString("base64url");
    const rows = await prisma.$queryRaw<
      { status: string; user_id: string | null; family_id: string | null; amr: string[] | null; active_role: string | null }[]
    >`SELECT * FROM platform.refresh_rotate(${sha256Hex(refreshToken)}, ${sha256Hex(next)}, ${refreshTtlSeconds()}::int, ${meta.userAgent})`;
    const r = rows[0];
    if (!r || r.status === "INVALID" || r.status === "EXPIRED") throw new AuthError("SESSION_INVALID");
    if (r.status === "REUSE_DETECTED") {
      if (r.user_id) await this.audit(r.user_id, null, "REFRESH_REUSE_DETECTED", meta);
      throw new AuthError("SESSION_REUSED");
    }
    const users = await prisma.$queryRaw<
      { user_id: string; is_active: boolean; display_name: string; roles: string[] }[]
    >`SELECT user_id, is_active, display_name, roles FROM platform.auth_lookup_id(${r.user_id}::uuid)`;
    const u = users[0];
    const roles = (u?.roles ?? []) as UserRole[];
    const amr = (r.amr ?? []) as Amr[];
    const role = roles.includes(r.active_role as UserRole) ? (r.active_role as UserRole) : defaultRole(roles);
    if (!u || !u.is_active || !role || (requiresMfa([role]) && !amr.some((a) => a === "otp" || a === "hwk"))) {
      await prisma.$executeRaw`SELECT platform.refresh_revoke_family(${sha256Hex(next)})`;
      throw new AuthError("SESSION_INVALID");
    }
    const claims: AccessClaims = { sub: u.user_id, role, roles, sid: r.family_id!, amr, name: u.display_name.slice(0, 120) };
    return { accessToken: await signAccessToken(claims), refreshToken: next, claims };
  }

  async logout(refreshToken: string | undefined, claims: AccessClaims | null, meta: RequestMeta): Promise<void> {
    if (refreshToken) await prisma.$executeRaw`SELECT platform.refresh_revoke_family(${sha256Hex(refreshToken)})`;
    if (claims) await this.audit(claims.sub, claims.role, "LOGOUT", meta);
  }

  async isSessionActive(sid: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ active: boolean }[]>`SELECT platform.session_is_active(${sid}::uuid) AS active`;
    return rows[0]?.active === true;
  }

  /* ------------------------------------------------------------------------ */

  private async limit(policy: Parameters<typeof enforceRateLimit>[1], id: string) {
    try {
      await enforceRateLimit(this.limiter, policy, id);
    } catch (e) {
      if (e instanceof Error && e.message === "RATE_LIMITED") {
        throw new AuthError("RATE_LIMITED", (e as { resetAt?: Date }).resetAt);
      }
      throw e;
    }
  }

  private async audit(
    userId: string,
    role: UserRole | null,
    action: string,
    meta: RequestMeta,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    // Sin rol (token reutilizado) el evento queda con actor ANONYMOUS: el
    // contexto sin user_id no valida ningún rol en platform.ctx_role().
    await withRlsContext(role ? { userId, role } : { role: "PATIENT" }, (tx) =>
      appendAudit(tx, {
        module: "SECURITY_ACCESS",
        action,
        entityType: "user",
        entityId: userId,
        metadata: extra,
        ipHash: ipHash(meta.ip),
      }),
    );
  }
}

let service: AuthService | undefined;
export function authService(): AuthService {
  service ??= new AuthService();
  return service;
}
