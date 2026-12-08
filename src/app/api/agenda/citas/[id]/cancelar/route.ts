import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { cancelAppointment } from "@/modules/scheduling/application/agenda-service";

/** Cancela una cita propia. Con menos de 24 h cuenta como inasistencia (lo decide la base). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "patient.agenda", strict: true });
  const id = z.uuid().parse((await params).id);
  return NextResponse.json({ status: await cancelAppointment({ userId: claims.sub, role: claims.role }, id, await req.json()) });
});
