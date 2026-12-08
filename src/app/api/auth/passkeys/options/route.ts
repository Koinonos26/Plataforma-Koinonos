import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { passkeyRegistrationOptions } from "@/modules/identity/infrastructure/passkeys";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";

/** Registrar una passkey nueva (requiere sesión vigente y no revocada). */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { strict: true });
  const { options, token } = await passkeyRegistrationOptions(claims, claims.name);
  const res = NextResponse.json(options);
  res.cookies.set(COOKIE.webauthn, token, cookieOptions("webauthn", 5 * 60));
  return res;
});
