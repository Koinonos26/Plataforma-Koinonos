import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { patientSlots } from "@/modules/scheduling/application/agenda-service";

export const GET = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.agenda" });
  const sp = req.nextUrl.searchParams;
  const patientId = z.uuid().parse(sp.get("patientId"));
  const slots = await patientSlots({ userId: claims.sub, role: claims.role }, patientId, {
    practitionerId: sp.get("practitionerId"), kind: sp.get("kind"), from: sp.get("from") ?? undefined,
  });
  return NextResponse.json({ slots }, { headers: { "cache-control": "no-store" } });
});
