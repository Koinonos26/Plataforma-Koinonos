import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { enrollCraft } from "@/modules/ola1/application/programs-service";

/** El facilitador inscribe a un familiar y se crea su plan de cobro CRAFT (2 cuotas). */
export const POST = handler<{ params: Promise<{ groupId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { groupId } = await params;
  return NextResponse.json(await enrollCraft({ userId: s.sub, role: s.role }, groupId, await req.json()));
});
