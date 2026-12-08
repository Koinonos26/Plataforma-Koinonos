import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { updateCraftEnrollment } from "@/modules/ola1/application/programs-service";

/** Cambia el estado de una inscripción o registra el ingreso a tratamiento del ser querido. */
export const POST = handler<{ params: Promise<{ enrollmentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { enrollmentId } = await params;
  return NextResponse.json(await updateCraftEnrollment({ userId: s.sub, role: s.role }, enrollmentId, await req.json()));
});
