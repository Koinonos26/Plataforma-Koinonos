import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { TeamError, setMemberActive, teamMessages } from "@/modules/identity/application/team-service";

/** Activa o desactiva una cuenta del equipo. Desactivar cierra sus sesiones abiertas. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "admin.users", strict: true });
  const { active } = z.object({ active: z.boolean() }).parse(await req.json());
  try {
    await setMemberActive({ userId: claims.sub, role: claims.role }, (await params).id, active);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof TeamError) throw new HttpError(teamMessages[e.code][0], e.code, { message: teamMessages[e.code][1] });
    throw e;
  }
});
