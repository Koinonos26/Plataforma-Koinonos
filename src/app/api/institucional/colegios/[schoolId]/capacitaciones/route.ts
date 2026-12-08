import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordTraining } from "@/modules/education/application/school-service";

/** Registra una capacitación con su acta (evidencia para la carpeta SEP). */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId } = await params;
  return NextResponse.json(await recordTraining({ userId: s.sub, role: s.role }, schoolId, await req.json()), { status: 201 });
});
