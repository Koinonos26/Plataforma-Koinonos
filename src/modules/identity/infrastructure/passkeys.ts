/**
 * Passkeys (WebAuthn) como segundo factor o factor adicional.
 *
 * - Registro: requiere sesión activa. El desafío viaja en un token firmado
 *   (cookie k_wa, 5 min), así no hace falta tabla de desafíos.
 * - Autenticación: desde el desafío MFA del login; permite solo credenciales
 *   del usuario. Se exige verificación de usuario (biometría o PIN).
 * - La llave pública se guarda cifrada (AES-256-GCM) en mfa_factors.secret_enc;
 *   sign_count protege contra autenticadores clonados.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { withRlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import { signChallengeToken, verifyChallengeToken, type AccessClaims } from "@/lib/security/jwt";
import { defaultRole } from "@/lib/security/rbac";
import { UserRole } from "@/generated/prisma/enums";
import { appendAudit } from "@/modules/audit/application/append";

const TTL = 5 * 60;

export function relyingParty(env: NodeJS.ProcessEnv = process.env) {
  const appUrl = env.APP_URL ?? "http://localhost:3000";
  return {
    rpID: env.WEBAUTHN_RP_ID ?? new URL(appUrl).hostname,
    rpName: env.WEBAUTHN_RP_NAME ?? "KOINONOS",
    origin: new URL(appUrl).origin,
  };
}

const WaChallenge = z.object({
  uid: z.uuid(),
  role: z.enum(UserRole),
  challenge: z.string().min(16),
  purpose: z.enum(["register", "authenticate"]),
});

const aad = (uid: string) => `mfa_factors.secret_enc:${uid}`;

/* -------------------------------------------------------------------------- */
/* Registro                                                                    */
/* -------------------------------------------------------------------------- */

export async function passkeyRegistrationOptions(claims: AccessClaims, userName: string) {
  const rp = relyingParty();
  const existing = await withRlsContext({ userId: claims.sub, role: claims.role }, (tx) =>
    tx.mfaFactor.findMany({ where: { userId: claims.sub, method: "PASSKEY" }, select: { credentialId: true } }),
  );
  const options = await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName,
    userDisplayName: claims.name,
    userID: new TextEncoder().encode(claims.sub),
    attestationType: "none",
    excludeCredentials: existing.filter((e) => e.credentialId).map((e) => ({ id: e.credentialId! })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  const token = await signChallengeToken(
    "webauthn",
    { uid: claims.sub, role: claims.role, challenge: options.challenge, purpose: "register" },
    TTL,
  );
  return { options, token };
}

export async function verifyPasskeyRegistration(
  claims: AccessClaims,
  token: string | undefined,
  response: RegistrationResponseJSON,
  label: string,
): Promise<boolean> {
  const c = await verifyChallengeToken("webauthn", token, WaChallenge);
  if (!c || c.purpose !== "register" || c.uid !== claims.sub) return false;
  const rp = relyingParty();
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: c.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpID,
    requireUserVerification: true,
  });
  if (!result.verified) return false;
  const cred = result.registrationInfo.credential;
  await withRlsContext({ userId: claims.sub, role: claims.role }, async (tx) => {
    await tx.mfaFactor.create({
      data: {
        userId: claims.sub,
        method: "PASSKEY",
        credentialId: cred.id,
        secretEnc: await fieldCipher().encrypt(cred.publicKey, aad(claims.sub)),
        signCount: cred.counter,
        label: label.slice(0, 60),
      },
      select: { id: true },
    });
    await appendAudit(tx, {
      module: "SECURITY_ACCESS",
      action: "MFA_ENROLLED",
      entityType: "user",
      entityId: claims.sub,
      metadata: { method: "PASSKEY" },
    });
  });
  return true;
}

/* -------------------------------------------------------------------------- */
/* Autenticación (segundo factor del login)                                    */
/* -------------------------------------------------------------------------- */

export async function passkeyAuthenticationOptions(uid: string, roles: UserRole[]) {
  const role = defaultRole(roles)!;
  const creds = await withRlsContext({ userId: uid, role }, (tx) =>
    tx.mfaFactor.findMany({ where: { userId: uid, method: "PASSKEY" }, select: { credentialId: true } }),
  );
  const options = await generateAuthenticationOptions({
    rpID: relyingParty().rpID,
    allowCredentials: creds.filter((c) => c.credentialId).map((c) => ({ id: c.credentialId! })),
    userVerification: "required",
  });
  const token = await signChallengeToken("webauthn", { uid, role, challenge: options.challenge, purpose: "authenticate" }, TTL);
  return { options, token };
}

export async function verifyPasskeyAuthentication(
  uid: string,
  token: string | undefined,
  response: AuthenticationResponseJSON,
): Promise<boolean> {
  const c = await verifyChallengeToken("webauthn", token, WaChallenge);
  if (!c || c.purpose !== "authenticate" || c.uid !== uid) return false;
  const rp = relyingParty();
  return withRlsContext({ userId: uid, role: c.role }, async (tx) => {
    const f = await tx.mfaFactor.findFirst({ where: { userId: uid, method: "PASSKEY", credentialId: response.id } });
    if (!f) return false;
    const publicKey = new Uint8Array(await fieldCipher().decrypt(f.secretEnc, aad(uid)));
    let verified = false;
    let newCounter = f.signCount;
    try {
      const r = await verifyAuthenticationResponse({
        response,
        expectedChallenge: c.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        credential: { id: f.credentialId!, publicKey, counter: f.signCount },
        requireUserVerification: true,
      });
      verified = r.verified;
      newCounter = r.authenticationInfo.newCounter;
    } catch {
      verified = false;
    }
    if (!verified) return false;
    await tx.mfaFactor.update({ where: { id: f.id }, data: { signCount: newCounter, lastUsedAt: new Date() }, select: { id: true } });
    return true;
  });
}
