import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createBag } from "@/modules/pastoral-pae/application/bag-service";

/** Crea una bolsa anónima (PAE pastoral o institucional). Solo administración. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "org.pae.manage", strict: true });
  return NextResponse.json(await createBag({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
