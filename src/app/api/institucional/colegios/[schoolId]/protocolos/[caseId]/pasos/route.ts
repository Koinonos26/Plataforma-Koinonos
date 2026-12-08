import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { completeProtocolStep } from "@/modules/education/application/school-service";

/** Registra el paso 1, 2 o 3 del caso con su nota. */
export const POST = handler<{ params: Promise<{ schoolId: string; caseId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId, caseId } = await params;
  return NextResponse.json(await completeProtocolStep({ userId: s.sub, role: s.role }, schoolId, caseId, await req.json()));
});
