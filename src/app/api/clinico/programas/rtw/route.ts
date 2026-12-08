import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createRtwCase } from "@/modules/ola1/application/programs-service";

/** Abre un caso de Retorno al Trabajo (8 semanas). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  return NextResponse.json(await createRtwCase({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
