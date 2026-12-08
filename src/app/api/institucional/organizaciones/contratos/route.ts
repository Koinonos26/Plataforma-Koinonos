import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createContract } from "@/modules/ola1/application/programs-service";

/** Registra un contrato institucional Plan Base o Combo (solo administración). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "org.pae.manage", strict: true });
  return NextResponse.json(await createContract({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
