import { NextResponse } from "next/server";
import { withRlsContext } from "@/lib/db/rls";
import { DEMO_DOMAIN, DEMO_VIDEO, ViewAsToken, presentationEnabled } from "@/modules/identity/application/presentation";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";

/**
 * Modo presentación: crea (o reutiliza) una cita en línea que empieza ahora entre
 * dos cuentas de demostración, para probar la sala sin esperar la hora agendada.
 */
export const POST = handler(async (req) => {
  if (!presentationEnabled()) throw new HttpError(404, "NOT_FOUND");
  const claims = await requireSession(req, { strict: true });
  const owner = await verifyChallengeToken("view_as", req.cookies.get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner && claims.role !== "ADMIN" && claims.role !== "SUPER_ADMIN") throw new HttpError(403, "FORBIDDEN");
  try {
    const rows = await withRlsContext({ userId: claims.sub, role: claims.role }, (tx) =>
      tx.$queryRaw<{ id: string }[]>`SELECT clinical_core.demo_video_appointment(
        ${`${DEMO_VIDEO.patient}@${DEMO_DOMAIN}`}, ${`${DEMO_VIDEO.practitioner}@${DEMO_DOMAIN}`})::text AS id`);
    return NextResponse.json({ id: rows[0]!.id });
  } catch (e) {
    const m = String((e as Error).message);
    if (m.includes("DEMO_SLOT_BUSY")) throw new HttpError(409, "DEMO_SLOT_BUSY");
    if (m.includes("DEMO_NOT_FOUND")) throw new HttpError(404, "NOT_FOUND");
    throw e;
  }
});
