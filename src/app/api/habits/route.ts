import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { PortalError, saveHabitCheckIn } from "@/modules/patient-portal/application/patient-service";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.habits.write" });
  const body = z.object({ patientId: z.uuid(), checkIn: z.unknown() }).parse(await req.json());
  try {
    await saveHabitCheckIn({ userId: claims.sub, role: claims.role }, body.patientId, body.checkIn);
  } catch (e) {
    if (e instanceof PortalError) throw new HttpError(e.code === "NO_PATIENT" ? 404 : 422, e.code);
    throw e;
  }
  return NextResponse.json({ ok: true });
});
