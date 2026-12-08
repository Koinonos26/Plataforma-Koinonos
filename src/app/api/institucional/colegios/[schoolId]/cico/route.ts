import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { enrollCico } from "@/modules/education/application/school-service";

/** Inscribe a un estudiante en CICO Internalizante con su código interno. */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId } = await params;
  return NextResponse.json(await enrollCico({ userId: s.sub, role: s.role }, schoolId, await req.json()), { status: 201 });
});
