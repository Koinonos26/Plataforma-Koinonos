import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createSma } from "@/modules/scheduling/application/sma-service";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "clinical.sma", strict: true });
  return NextResponse.json({ id: await createSma({ userId: claims.sub, role: claims.role }, await req.json()) }, { status: 201 });
});
