import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { setGoalStatus } from "@/modules/clinical/application/episode-service";

/** Cierra un objetivo: logrado, logro parcial o descartado. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const goalId = z.uuid().parse((await params).id);
  await setGoalStatus({ userId: claims.sub, role: claims.role }, goalId, await req.json());
  return NextResponse.json({ ok: true });
});
