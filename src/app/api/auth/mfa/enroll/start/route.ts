import { NextResponse } from "next/server";
import { authService } from "@/modules/identity/application/auth-service";
import { HttpError, handler } from "@/modules/identity/infrastructure/next-session";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { verifyAccessToken } from "@/lib/security/jwt";
import { totpQrDataUrl } from "@/lib/security/totp-qr";

/**
 * Genera un secreto TOTP. Sirve en dos casos: durante el ingreso de un rol
 * que exige MFA y aún no lo tiene (cookie k_mfa), o desde "Seguridad" con sesión.
 */
export const POST = handler(async (req) => {
  const claims = await verifyAccessToken(req.cookies.get(COOKIE.access)?.value);
  const mfa = req.cookies.get(COOKIE.mfa)?.value;
  if (!claims && !mfa) throw new HttpError(401, "UNAUTHENTICATED");
  const r = await authService().startTotpEnrollment(
    claims ? { kind: "session", claims } : { kind: "mfa_enroll", token: mfa },
  );
  const res = NextResponse.json({ secret: r.secret, otpauth: r.otpauth, qr: await totpQrDataUrl(r.otpauth) });
  res.cookies.set(COOKIE.mfa, r.enrollToken, cookieOptions("mfa", 10 * 60));
  return res;
});
