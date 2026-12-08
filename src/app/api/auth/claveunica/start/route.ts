import { type NextRequest, NextResponse } from "next/server";
import { buildAuthorizeUrl, claveUnicaConfig } from "@/modules/identity/infrastructure/claveunica";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { flag } from "@/lib/flags";

export async function GET(req: NextRequest) {
  const cfg = claveUnicaConfig();
  if (!(await flag("integrations.claveunica")) || !cfg) {
    return NextResponse.redirect(new URL("/ingresar?motivo=claveunica-no-disponible", req.url));
  }
  const { url, stateToken } = await buildAuthorizeUrl(cfg);
  const res = NextResponse.redirect(url);
  res.cookies.set(COOKIE.oidc, stateToken, cookieOptions("oidc", 10 * 60));
  return res;
}
