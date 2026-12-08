import { NextResponse } from "next/server";
import { authService } from "@/modules/identity/application/auth-service";
import { clearSessionCookies, handler, requestMeta } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { verifyAccessToken } from "@/lib/security/jwt";

export const POST = handler(async (req) => {
  const claims = await verifyAccessToken(req.cookies.get(COOKIE.access)?.value);
  await authService().logout(req.cookies.get(COOKIE.refresh)?.value, claims, requestMeta(req));
  return clearSessionCookies(NextResponse.json({ ok: true }));
});
