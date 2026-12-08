import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { linkCraftS6 } from "@/modules/ola1/application/programs-service";

/** Registra o quita el vínculo con un paciente del Plan S6 Libertad (recalcula la tarifa si no hay cuotas pagadas). */
export const POST = handler<{ params: Promise<{ enrollmentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const { enrollmentId } = await params;
  return NextResponse.json(await linkCraftS6({ userId: s.sub, role: s.role }, enrollmentId, await req.json()));
});
