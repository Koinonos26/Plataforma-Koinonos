import { NextResponse } from "next/server";
import { RegisterInput } from "@/modules/identity/domain/schemas";
import { authService } from "@/modules/identity/application/auth-service";
import { handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { homeByRole } from "@/lib/security/rbac";

/** Autoregistro de paciente adulto o apoderado. Entrega sesión inmediata. */
export const POST = handler(async (req) => {
  const input = RegisterInput.parse(await req.json());
  const s = await authService().register(input, requestMeta(req));
  return setSessionCookies(NextResponse.json({ ok: true, next: homeByRole[s.claims.role] }, { status: 201 }), s);
});
