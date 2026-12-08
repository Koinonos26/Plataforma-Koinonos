import { NextResponse } from "next/server";
import { z } from "zod";
import { TotpCode } from "@/modules/identity/domain/schemas";
import { authService } from "@/modules/identity/application/auth-service";
import { handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";

export const POST = handler(async (req) => {
  const { code } = z.object({ code: TotpCode }).parse(await req.json());
  const s = await authService().confirmTotpEnrollment(req.cookies.get(COOKIE.mfa)?.value, code, requestMeta(req));
  return setSessionCookies(NextResponse.json({ step: "done", next: homeByRole[s.claims.role] }), s);
});
