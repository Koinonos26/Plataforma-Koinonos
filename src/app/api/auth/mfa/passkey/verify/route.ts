import { NextResponse } from "next/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { AuthError, authService } from "@/modules/identity/application/auth-service";
import { handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { verifyPasskeyAuthentication } from "@/modules/identity/infrastructure/passkeys";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { prisma } from "@/lib/db/prisma";
import { COOKIE } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";

export const POST = handler(async (req) => {
  const svc = authService();
  const c = await svc.verifyMfaChallenge(req.cookies.get(COOKIE.mfa)?.value);
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "mfa", c.uid);
  const body = (await req.json()) as AuthenticationResponseJSON;
  const ok = await verifyPasskeyAuthentication(c.uid, req.cookies.get(COOKIE.webauthn)?.value, body);
  if (!ok) throw new AuthError("MFA_INVALID");
  const s = await svc.issueSession(c.uid, c.roles, c.name, [...c.amr, "hwk"], requestMeta(req));
  const res = setSessionCookies(NextResponse.json({ step: "done", next: homeByRole[s.claims.role] }), s);
  res.cookies.delete(COOKIE.webauthn);
  return res;
});
