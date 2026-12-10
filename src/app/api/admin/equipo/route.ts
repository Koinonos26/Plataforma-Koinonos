import { NextResponse } from "next/server";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { TeamError, registerMember, teamMessages } from "@/modules/identity/application/team-service";

/** Da de alta a una persona del equipo (ADMIN / SUPER_ADMIN; la base decide qué roles puede otorgar). */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "admin.users", strict: true });
  try {
    const userId = await registerMember({ userId: claims.sub, role: claims.role }, await req.json());
    return NextResponse.json({ ok: true, userId });
  } catch (e) {
    if (e instanceof TeamError) throw new HttpError(teamMessages[e.code][0], e.code, { message: teamMessages[e.code][1] });
    throw e;
  }
});
