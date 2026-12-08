import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { generateSepFolder } from "@/modules/education/application/school-service";

/** Genera (o regenera, si el mes no ha cerrado) la carpeta mensual PME/SEP. */
export const POST = handler<{ params: Promise<{ schoolId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "school.dashboard", strict: true });
  const { schoolId } = await params;
  const { month } = z.object({ month: z.string() }).parse(await req.json());
  return NextResponse.json(await generateSepFolder({ userId: s.sub, role: s.role }, schoolId, month));
});
