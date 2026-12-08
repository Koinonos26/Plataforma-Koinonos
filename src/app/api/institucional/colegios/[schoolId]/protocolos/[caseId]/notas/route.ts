import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { addProtocolNote } from "@/modules/education/application/school-service";

/** Agrega una nota a la bitácora del caso (no se edita ni se borra). */
export const POST = handler<{ params: Promise<{ schoolId: string; caseId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId, caseId } = await params;
  return NextResponse.json(await addProtocolNote({ userId: s.sub, role: s.role }, schoolId, caseId, await req.json()), { status: 201 });
});
