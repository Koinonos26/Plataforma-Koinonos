import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { addAddendum, discardDraft, signNote, updateDraft } from "@/modules/clinical/application/chart-service";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("update"), note: z.unknown() }),
  z.object({ action: z.literal("sign") }),
  z.object({ action: z.literal("discard") }),
  z.object({ action: z.literal("addendum"), addendum: z.unknown() }),
]);

/** Borrador: actualizar, firmar o descartar. Evolución firmada: solo adendas. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const id = z.uuid().parse((await params).id);
  const b = Body.parse(await req.json());
  const c = { userId: claims.sub, role: claims.role };
  if (b.action === "update") await updateDraft(c, id, b.note);
  else if (b.action === "sign") await signNote(c, id);
  else if (b.action === "discard") await discardDraft(c, id);
  else return NextResponse.json({ id: await addAddendum(c, id, b.addendum) }, { status: 201 });
  return NextResponse.json({ ok: true });
});
