import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { changeCicoStatus } from "@/modules/education/application/school-service";

/** Retiro gradual, paso a Tramo 3 o cierre. */
export const POST = handler<{ params: Promise<{ schoolId: string; studentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId, studentId } = await params;
  return NextResponse.json(await changeCicoStatus({ userId: s.sub, role: s.role }, schoolId, studentId, await req.json()));
});
