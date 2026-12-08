import { type NextRequest, NextResponse } from "next/server";
import { buildGoogleAuthorizeUrl, googleConfig } from "@/modules/identity/infrastructure/google";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";

export async function GET(req: NextRequest) {
  const cfg = googleConfig();
  if (!cfg) return NextResponse.redirect(new URL("/ingresar?motivo=google-no-disponible", req.url));
  const { url, stateToken } = await buildGoogleAuthorizeUrl(cfg);
  const res = NextResponse.redirect(url);
  res.cookies.set(COOKIE.oidc, stateToken, cookieOptions("oidc", 10 * 60));
  return res;
}
