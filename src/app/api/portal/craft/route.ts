import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { joinCraftGroup } from "@/modules/ola1/application/programs-service";

/** El familiar se inscribe en un grupo CRAFT abierto. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "patient.portal", strict: true });
  return NextResponse.json(await joinCraftGroup({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
