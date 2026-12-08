import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createRetainer } from "@/modules/ola1/application/programs-service";

/** Crea un retainer anual de Crisis y Duelo (solo administración). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "org.pae.manage", strict: true });
  return NextResponse.json(await createRetainer({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
