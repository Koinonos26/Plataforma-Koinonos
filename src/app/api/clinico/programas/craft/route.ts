import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createCraftGroup } from "@/modules/ola1/application/programs-service";

/** Crea un grupo CRAFT; quien lo crea es el facilitador. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  return NextResponse.json(await createCraftGroup({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
