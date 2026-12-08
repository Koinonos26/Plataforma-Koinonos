import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { lookupHash } from "@/lib/security/crypto";
import { joinAppointment } from "@/modules/telemedicine/application/video-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "video.join", strict: true });
  const id = z.uuid().parse((await params).id);
  const t = await joinAppointment({ userId: claims.sub, role: claims.role }, id, lookupHash(requestMeta(req).ip, "audit:ip"));
  return NextResponse.json(t, { headers: { "cache-control": "no-store" } });
});
