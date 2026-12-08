import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { cancelAppointment, completeAppointment, markNoShow, startAppointment } from "@/modules/scheduling/application/agenda-service";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("complete") }),
  z.object({ action: z.literal("no-show") }),
  z.object({ action: z.literal("cancel"), reason: z.string() }),
]);

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.agenda", strict: true });
  const id = z.uuid().parse((await params).id);
  const b = Body.parse(await req.json());
  const c = { userId: claims.sub, role: claims.role };
  switch (b.action) {
    case "start":
      await startAppointment(c, id);
      return NextResponse.json({ ok: true });
    case "complete":
      return NextResponse.json(await completeAppointment(c, id));
    case "no-show":
      return NextResponse.json(await markNoShow(c, id));
    case "cancel":
      return NextResponse.json({ status: await cancelAppointment(c, id, { reason: b.reason }) });
  }
});
