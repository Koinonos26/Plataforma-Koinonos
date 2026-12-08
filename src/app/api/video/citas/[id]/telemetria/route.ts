import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { recordTelemetry } from "@/modules/telemedicine/application/video-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "video.join" });
  const id = z.uuid().parse((await params).id);
  await recordTelemetry({ userId: claims.sub, role: claims.role }, id, await req.json());
  return NextResponse.json({ ok: true });
});
