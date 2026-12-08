import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { setRtwConsent } from "@/modules/ola1/application/programs-service";

/** Registra si la persona autoriza informar su avance al empleador. */
export const POST = handler<{ params: Promise<{ caseId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { caseId } = await params;
  return NextResponse.json(await setRtwConsent({ userId: s.sub, role: s.role }, caseId, await req.json()));
});
