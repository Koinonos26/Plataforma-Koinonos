import { NextResponse } from "next/server";
import { handler, HttpError, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordScreening } from "@/modules/education/application/school-service";

/** Carga del tamizaje Dual-Factor por curso. Solo el equipo Koinonos (ADMIN). */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  if (s.role !== "ADMIN" && s.role !== "SUPER_ADMIN") throw new HttpError(403, "FORBIDDEN");
  const { schoolId } = await params;
  return NextResponse.json(await recordScreening({ userId: s.sub, role: s.role }, schoolId, await req.json()));
});
