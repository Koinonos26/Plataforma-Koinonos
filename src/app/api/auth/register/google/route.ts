import { NextResponse } from "next/server";
import { GoogleRegisterInput } from "@/modules/identity/domain/schemas";
import { authService } from "@/modules/identity/application/auth-service";
import { GoogleSignup } from "@/modules/identity/infrastructure/google";
import { HttpError, handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";
import { homeByRole } from "@/lib/security/rbac";

/**
 * Completa el registro de una persona que llegó con Google: el correo sale del
 * token firmado (k_gsu), nunca del cuerpo de la solicitud.
 */
export const POST = handler(async (req) => {
  const g = await verifyChallengeToken("google_signup", req.cookies.get(COOKIE.googleSignup)?.value, GoogleSignup);
  if (!g) throw new HttpError(401, "GOOGLE_SIGNUP_EXPIRED");
  const input = GoogleRegisterInput.parse(await req.json());
  const s = await authService().registerWithGoogle(g.email, input, requestMeta(req));
  const res = setSessionCookies(NextResponse.json({ ok: true, next: homeByRole[s.claims.role] }, { status: 201 }), s);
  res.cookies.delete(COOKIE.googleSignup);
  return res;
});
