import { NextResponse } from "next/server";
import { submitTriage } from "@/modules/triage/application/submit-triage";
import { HttpError, handler, requestMeta } from "@/modules/identity/infrastructure/next-session";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { prisma } from "@/lib/db/prisma";
import { flag } from "@/lib/flags";

/** Triaje abierto (sin cuenta). Límite por IP para evitar abuso. */
export const POST = handler(async (req) => {
  if (!(await flag("core.triage"))) throw new HttpError(503, "TRIAGE_DISABLED");
  const meta = requestMeta(req);
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "triage", meta.ip);
  const r = await submitTriage(await req.json(), { ip: meta.ip });
  const res = NextResponse.json({ triageId: r.triageId, result: r.result }, { status: 201 });
  res.cookies.set(COOKIE.triage, r.visitorToken, cookieOptions("triage", 24 * 60 * 60));
  return res;
});
