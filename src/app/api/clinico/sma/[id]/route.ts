import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { closeSma, smaRoom, smaTurn } from "@/modules/scheduling/application/sma-service";

/** Estado de la sala grupal (panel lateral, turnos y evoluciones). */
export const GET = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.sma" });
  const room = await smaRoom({ userId: claims.sub, role: claims.role }, z.uuid().parse((await params).id));
  return NextResponse.json(room, { headers: { "cache-control": "no-store" } });
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("turn"), turn: z.unknown() }),
  z.object({ action: z.literal("close") }),
]);

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.sma", strict: true });
  const id = z.uuid().parse((await params).id);
  const b = Body.parse(await req.json());
  if (b.action === "turn") {
    await smaTurn({ userId: claims.sub, role: claims.role }, id, b.turn);
    return NextResponse.json({ ok: true });
  }
  const r = await closeSma({ userId: claims.sub, role: claims.role }, id);
  return NextResponse.json({ completed: r.completed, noShows: r.noShows, boletas: r.boletas });
});
