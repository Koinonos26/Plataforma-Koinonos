import { NextResponse } from "next/server";
import { LoginInput } from "@/modules/identity/domain/schemas";
import { authService } from "@/modules/identity/application/auth-service";
import { handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";

/**
 * Paso 1 del ingreso. Respuestas:
 *  { step: "done", next }            sesión entregada
 *  { step: "mfa", methods }          falta el segundo factor (cookie k_mfa)
 *  { step: "mfa_enroll" }            debe crear su segundo factor (cookie k_mfa)
 */
export const POST = handler(async (req) => {
  const input = LoginInput.parse(await req.json());
  const r = await authService().login(input, requestMeta(req));
  if (r.kind === "session") {
    return setSessionCookies(NextResponse.json({ step: "done", next: homeByRole[r.session.claims.role] }), r.session);
  }
  const res = NextResponse.json(r.kind === "mfa" ? { step: "mfa", methods: r.methods } : { step: "mfa_enroll" });
  res.cookies.set(COOKIE.mfa, r.challenge, cookieOptions("mfa", 10 * 60));
  return res;
});
