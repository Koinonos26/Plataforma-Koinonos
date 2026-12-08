import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { openProtocolCase } from "@/modules/education/application/school-service";

/** Abre un caso de protocolo; la base fija los plazos de 24 h, 48 h y 10 días. */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId } = await params;
  return NextResponse.json(await openProtocolCase({ userId: s.sub, role: s.role }, schoolId, await req.json()), { status: 201 });
});
