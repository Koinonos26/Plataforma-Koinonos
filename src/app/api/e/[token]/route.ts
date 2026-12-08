import { NextResponse } from "next/server";
import { HttpError, handler, requestMeta } from "@/modules/identity/infrastructure/next-session";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { prisma } from "@/lib/db/prisma";
import { flag } from "@/lib/flags";
import { submitResponse } from "@/modules/org-idok/application/idok-service";
import { tokenMark } from "@/modules/org-idok/domain/idok";

/**
 * Respuesta anónima IDOK-42 (sin cuenta). No se guarda IP, usuario ni hora:
 * la base registra solo la fecha. El límite usa un hash de red + token en la
 * tabla de límites (expira con la ventana) y no se liga a la respuesta.
 * La cookie k_idok es solo un aviso de "ya respondiste" en este equipo.
 */
export const POST = handler<{ params: Promise<{ token: string }> }>(async (req, { params }) => {
  if (!(await flag("b2b.org_idok42"))) throw new HttpError(503, "IDOK_DISABLED");
  const { token } = await params;
  const meta = requestMeta(req);
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "idokSubmit", `${meta.ip}|${token.toUpperCase()}`);
  await submitResponse(token, await req.json());
  const res = NextResponse.json({ ok: true }, { status: 201 });
  const done = new Set((req.cookies.get(COOKIE.idok)?.value ?? "").split(".").filter(Boolean));
  done.add(tokenMark(token));
  res.cookies.set(COOKIE.idok, [...done].slice(-20).join("."), { ...cookieOptions("idok", 60 * 60 * 24 * 60), path: "/" });
  return res;
});
