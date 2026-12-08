import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { removeAvailability } from "@/modules/scheduling/application/agenda-service";

/** Elimina un bloque (la base lo impide si tiene citas activas dentro). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.agenda", strict: true });
  await removeAvailability({ userId: claims.sub, role: claims.role }, z.uuid().parse((await params).id));
  return NextResponse.json({ ok: true });
});
