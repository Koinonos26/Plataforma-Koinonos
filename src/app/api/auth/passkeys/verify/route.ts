import { NextResponse } from "next/server";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { verifyPasskeyRegistration } from "@/modules/identity/infrastructure/passkeys";
import { COOKIE } from "@/lib/security/cookies";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { strict: true });
  const body = (await req.json()) as { response: RegistrationResponseJSON; label?: string };
  const ok = await verifyPasskeyRegistration(claims, req.cookies.get(COOKIE.webauthn)?.value, body.response, body.label ?? "Passkey");
  if (!ok) throw new HttpError(400, "PASSKEY_INVALID");
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE.webauthn);
  return res;
});
