import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { saveFormulation } from "@/modules/clinical/application/episode-service";

/** Guarda el borrador de la formulación (o lo firma con sign = true). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const episodeId = z.uuid().parse((await params).id);
  return NextResponse.json(await saveFormulation({ userId: claims.sub, role: claims.role }, episodeId, await req.json()));
});
