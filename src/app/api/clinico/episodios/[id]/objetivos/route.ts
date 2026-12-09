import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { addGoal } from "@/modules/clinical/application/episode-service";

/** Agrega un objetivo terapéutico (máximo 3 en curso). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const episodeId = z.uuid().parse((await params).id);
  return NextResponse.json({ id: await addGoal({ userId: claims.sub, role: claims.role }, episodeId, await req.json()) }, { status: 201 });
});
