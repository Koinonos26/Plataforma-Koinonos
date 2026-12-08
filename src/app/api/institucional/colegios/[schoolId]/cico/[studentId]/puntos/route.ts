import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordCicoPoints } from "@/modules/education/application/school-service";

/** Registra (o corrige) los puntos de un día hábil. */
export const POST = handler<{ params: Promise<{ schoolId: string; studentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId, studentId } = await params;
  return NextResponse.json(await recordCicoPoints({ userId: s.sub, role: s.role }, schoolId, studentId, await req.json()));
});
