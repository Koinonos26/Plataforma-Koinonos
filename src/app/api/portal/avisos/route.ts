import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { markNotificationsRead } from "@/modules/patient-portal/application/notifications-service";

/** Marca avisos del portal como leídos (RLS: solo los del propio paciente o representado). */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.portal" });
  const changed = await markNotificationsRead({ userId: claims.sub, role: claims.role }, await req.json());
  return NextResponse.json({ ok: true, changed });
});
