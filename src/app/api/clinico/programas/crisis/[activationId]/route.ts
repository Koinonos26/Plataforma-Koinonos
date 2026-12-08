import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { advanceCrisis } from "@/modules/ola1/application/programs-service";

/** Primer contacto, reclasificación, cierre o seguimiento de una activación. */
export const POST = handler<{ params: Promise<{ activationId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { activationId } = await params;
  return NextResponse.json(await advanceCrisis({ userId: s.sub, role: s.role }, activationId, await req.json()));
});
