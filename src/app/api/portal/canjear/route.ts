import { NextResponse } from "next/server";
import { handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { prisma } from "@/lib/db/prisma";
import { redeemCode } from "@/modules/pastoral-pae/application/bag-service";

/** Canje de un código de bolsa por el paciente o su representante. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "patient.portal", strict: true });
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "bagRedeem", `${s.sub}|${requestMeta(req).ip}`);
  return NextResponse.json(await redeemCode({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
