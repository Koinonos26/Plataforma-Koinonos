import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { updateAlert } from "@/modules/clinical/application/chart-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.alerts.manage", strict: true });
  const id = z.uuid().parse((await params).id);
  const { status } = z.object({ status: z.enum(["ACKNOWLEDGED", "RESOLVED"]) }).parse(await req.json());
  await updateAlert({ userId: claims.sub, role: claims.role }, id, status);
  return NextResponse.json({ ok: true });
});
