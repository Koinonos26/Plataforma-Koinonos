import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordCraftSession } from "@/modules/ola1/application/programs-service";

/** Registra la asistencia de una sesión del grupo. */
export const POST = handler<{ params: Promise<{ groupId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { groupId } = await params;
  return NextResponse.json(await recordCraftSession({ userId: s.sub, role: s.role }, groupId, await req.json()));
});
