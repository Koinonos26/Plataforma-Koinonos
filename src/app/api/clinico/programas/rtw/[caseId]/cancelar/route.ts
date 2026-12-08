import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { cancelRtwCase } from "@/modules/ola1/application/programs-service";

/** Cancela un caso con motivo. */
export const POST = handler<{ params: Promise<{ caseId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { caseId } = await params;
  return NextResponse.json(await cancelRtwCase({ userId: s.sub, role: s.role }, caseId, await req.json()));
});
