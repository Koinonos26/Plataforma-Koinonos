import { NextResponse } from "next/server";
import { authService } from "@/modules/identity/application/auth-service";
import { handler } from "@/modules/identity/infrastructure/next-session";
import { passkeyAuthenticationOptions } from "@/modules/identity/infrastructure/passkeys";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";

/** Opciones WebAuthn para el segundo factor del ingreso. */
export const POST = handler(async (req) => {
  const c = await authService().verifyMfaChallenge(req.cookies.get(COOKIE.mfa)?.value);
  const { options, token } = await passkeyAuthenticationOptions(c.uid, c.roles);
  const res = NextResponse.json(options);
  res.cookies.set(COOKIE.webauthn, token, cookieOptions("webauthn", 5 * 60));
  return res;
});
