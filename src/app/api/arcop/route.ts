import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requestMeta, requireSession, HttpError } from "@/modules/identity/infrastructure/next-session";
import { createArcopRequest, PortalError } from "@/modules/patient-portal/application/patient-service";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { lookupHash } from "@/lib/security/crypto";
import { prisma } from "@/lib/db/prisma";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.arcop.request", strict: true });
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "arcop", claims.sub);
  const body = z.object({ patientId: z.uuid(), request: z.unknown() }).parse(await req.json());
  try {
    const r = await createArcopRequest(
      { userId: claims.sub, role: claims.role },
      body.patientId,
      body.request,
      lookupHash(requestMeta(req).ip, "audit:ip"),
    );
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    if (e instanceof PortalError) throw new HttpError(404, e.code);
    throw e;
  }
});
