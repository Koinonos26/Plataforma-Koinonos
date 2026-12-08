import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { issueReferral } from "@/modules/education/application/school-service";

/** Emite un código Fast-Track Tramo 3 (opcionalmente ligado a un caso de protocolo). */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId } = await params;
  const { caseId } = z.object({ caseId: z.uuid().optional() }).parse(await req.json().catch(() => ({})));
  return NextResponse.json(await issueReferral({ userId: s.sub, role: s.role }, schoolId, caseId), { status: 201 });
});
