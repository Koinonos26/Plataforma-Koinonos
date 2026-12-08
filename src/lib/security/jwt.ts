/**
 * Tokens firmados (JWT HS256 con jose).
 *
 * Hay dos familias, separadas por "aud" para que un token de una no sirva
 * en la otra:
 *  - koinonos:access    sesión de corta duración (cookie k_at, 10 min).
 *  - koinonos:<desafío> pasos intermedios: MFA pendiente, enrolamiento MFA,
 *                       desafío WebAuthn, estado OIDC de ClaveÚnica.
 *
 * Rotación de la llave: JWT_SIGNING_KEY_BASE64 firma; JWT_SIGNING_KEY_PREVIOUS_BASE64
 * (opcional) solo verifica, mientras expiran los tokens emitidos con la anterior.
 */
import { jwtVerify, SignJWT, errors as joseErrors } from "jose";
import { z } from "zod";
import { UserRole } from "@/generated/prisma/enums";

const ISSUER = "koinonos";
const ALG = "HS256";

interface SigningKeys {
  current: Uint8Array;
  previous?: Uint8Array;
}

let cachedKeys: SigningKeys | undefined;

function decode(name: string, b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 32) throw new Error(`${name} debe tener al menos 32 bytes (openssl rand -base64 32)`);
  return new Uint8Array(buf);
}

export function signingKeys(env: NodeJS.ProcessEnv = process.env): SigningKeys {
  if (cachedKeys && env === process.env) return cachedKeys;
  const cur = env.JWT_SIGNING_KEY_BASE64;
  if (!cur) throw new Error("Falta JWT_SIGNING_KEY_BASE64");
  const keys: SigningKeys = { current: decode("JWT_SIGNING_KEY_BASE64", cur) };
  if (env.JWT_SIGNING_KEY_PREVIOUS_BASE64) {
    keys.previous = decode("JWT_SIGNING_KEY_PREVIOUS_BASE64", env.JWT_SIGNING_KEY_PREVIOUS_BASE64);
  }
  if (env === process.env) cachedKeys = keys;
  return keys;
}

/** Solo para pruebas. */
export function resetSigningKeysCache(): void {
  cachedKeys = undefined;
}

export const accessTtlSeconds = (): number => Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 600);

/** Métodos de autenticación usados (RFC 8176). */
export const Amr = z.enum(["pwd", "otp", "hwk", "claveunica", "google"]);
export type Amr = z.infer<typeof Amr>;

export const AccessClaims = z.object({
  sub: z.uuid(),
  /** Rol activo con el que se fija el contexto RLS. */
  role: z.enum(UserRole),
  /** Todos los roles vigentes del usuario (para cambiar de rol sin reingresar). */
  roles: z.array(z.enum(UserRole)).min(1),
  /** Familia de refresh token = id de la sesión (permite revocarla). */
  sid: z.uuid(),
  amr: z.array(Amr).min(1),
  name: z.string().max(120),
  orgId: z.uuid().optional(),
});
export type AccessClaims = z.infer<typeof AccessClaims>;

export async function signAccessToken(claims: AccessClaims, ttlSeconds = accessTtlSeconds()): Promise<string> {
  const c = AccessClaims.parse(claims);
  const { sub, ...rest } = c;
  return new SignJWT(rest)
    .setProtectedHeader({ alg: ALG, typ: "JWT" })
    .setIssuer(ISSUER)
    .setAudience("koinonos:access")
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .sign(signingKeys().current);
}

async function verifyWithRotation(token: string, audience: string) {
  const keys = signingKeys();
  try {
    return await jwtVerify(token, keys.current, { issuer: ISSUER, audience, algorithms: [ALG] });
  } catch (e) {
    if (keys.previous && e instanceof joseErrors.JWSSignatureVerificationFailed) {
      return jwtVerify(token, keys.previous, { issuer: ISSUER, audience, algorithms: [ALG] });
    }
    throw e;
  }
}

/** Devuelve los claims o null si el token es inválido o venció. Nunca lanza. */
export async function verifyAccessToken(token: string | undefined): Promise<AccessClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await verifyWithRotation(token, "koinonos:access");
    const parsed = AccessClaims.safeParse({ ...payload, sub: payload.sub });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Tokens de desafío (pasos intermedios)                                       */
/* -------------------------------------------------------------------------- */

export const ChallengeKind = z.enum(["mfa", "mfa_enroll", "webauthn", "oidc", "google_signup", "view_as"]);
export type ChallengeKind = z.infer<typeof ChallengeKind>;

export async function signChallengeToken(
  kind: ChallengeKind,
  payload: Record<string, unknown>,
  ttlSeconds: number,
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: ALG, typ: "JWT" })
    .setIssuer(ISSUER)
    .setAudience(`koinonos:${kind}`)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .sign(signingKeys().current);
}

export async function verifyChallengeToken<T extends z.ZodType>(
  kind: ChallengeKind,
  token: string | undefined,
  schema: T,
): Promise<z.infer<T> | null> {
  if (!token) return null;
  try {
    const { payload } = await verifyWithRotation(token, `koinonos:${kind}`);
    const parsed = schema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
