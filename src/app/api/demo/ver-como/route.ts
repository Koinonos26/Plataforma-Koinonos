import { NextResponse } from "next/server";
import { z } from "zod";
import { authService } from "@/modules/identity/application/auth-service";
import { ViewAsToken, VIEW_AS_TTL, findDemoUser, presentationEnabled } from "@/modules/identity/application/presentation";
import { HttpError, handler, requestMeta, requireSession, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { signChallengeToken, verifyChallengeToken } from "@/lib/security/jwt";
import { homeByRole } from "@/lib/security/rbac";

// destino: solo la sala de video de una cita (videollamada de prueba).
const Body = z.object({ cuenta: z.string().min(1).max(40), destino: z.string().regex(/^\/sala\/[0-9a-f-]{36}$/).optional() });

/**
 * Modo presentación: entra como una cuenta de demostración, o vuelve a la
 * cuenta propia con { cuenta: "propia" }. Solo en pruebas y solo para quien
 * ingresó como ADMIN (o ya está en modo presentación).
 */
export const POST = handler(async (req) => {
  if (!presentationEnabled()) throw new HttpError(404, "NOT_FOUND");
  const { cuenta, destino } = Body.parse(await req.json());
  const claims = await requireSession(req, { strict: true });
  let owner = await verifyChallengeToken("view_as", req.cookies.get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner) {
    if (claims.role !== "ADMIN" && claims.role !== "SUPER_ADMIN") throw new HttpError(403, "FORBIDDEN");
    owner = { uid: claims.sub, roles: claims.roles, name: claims.name, amr: claims.amr };
  }
  const meta = requestMeta(req);

  if (cuenta === "propia") {
    const s = await authService().issueSession(owner.uid, owner.roles, owner.name, owner.amr, meta);
    const res = setSessionCookies(NextResponse.json({ ok: true, next: homeByRole[s.claims.role] }), s);
    res.cookies.delete(COOKIE.viewAs);
    return res;
  }

  const demo = await findDemoUser(cuenta);
  if (!demo) throw new HttpError(404, "NOT_FOUND");
  // El segundo factor que validó el administrador cubre el recorrido.
  const s = await authService().issueSession(demo.userId, demo.roles, demo.name, owner.amr, meta);
  const res = setSessionCookies(NextResponse.json({ ok: true, next: destino ?? homeByRole[s.claims.role] }), s);
  res.cookies.set(COOKIE.viewAs, await signChallengeToken("view_as", owner, VIEW_AS_TTL), cookieOptions("viewAs", VIEW_AS_TTL));
  return res;
});
