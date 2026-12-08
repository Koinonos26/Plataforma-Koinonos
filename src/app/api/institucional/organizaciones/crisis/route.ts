import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { requestCrisis } from "@/modules/ola1/application/programs-service";

/** Solicita una activación de Crisis y Duelo (cliente o equipo Koinonos). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { strict: true });
  return NextResponse.json(await requestCrisis({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
