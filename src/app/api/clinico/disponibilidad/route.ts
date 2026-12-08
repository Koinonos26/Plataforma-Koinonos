import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { addAvailability, addWeeklyAvailability } from "@/modules/scheduling/application/agenda-service";

/** Nuevo bloque de disponibilidad; con `weeks` se repite semanalmente (máximo 12). */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "clinical.agenda", strict: true });
  const b = z.object({ block: z.unknown(), weeks: z.number().int().min(1).max(12).default(1) }).parse(await req.json());
  if (b.weeks === 1) return NextResponse.json({ id: await addAvailability({ userId: claims.sub, role: claims.role }, b.block) }, { status: 201 });
  return NextResponse.json(await addWeeklyAvailability({ userId: claims.sub, role: claims.role }, b.block, b.weeks), { status: 201 });
});
