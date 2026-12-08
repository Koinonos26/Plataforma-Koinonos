import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { bookAppointment } from "@/modules/scheduling/application/agenda-service";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { prisma } from "@/lib/db/prisma";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.agenda", strict: true });
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "booking", claims.sub);
  const b = z.object({ patientId: z.uuid(), booking: z.unknown() }).parse(await req.json());
  return NextResponse.json(await bookAppointment({ userId: claims.sub, role: claims.role }, b.patientId, b.booking), { status: 201 });
});
