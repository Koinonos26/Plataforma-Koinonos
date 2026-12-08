import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordPsychometric } from "@/modules/clinical/application/chart-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const patientId = z.uuid().parse((await params).id);
  return NextResponse.json({ id: await recordPsychometric({ userId: claims.sub, role: claims.role }, patientId, await req.json()) }, { status: 201 });
});
