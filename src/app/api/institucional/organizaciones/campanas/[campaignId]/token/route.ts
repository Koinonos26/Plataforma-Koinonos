import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { rotateToken } from "@/modules/org-idok/application/idok-service";

/** Reemplaza el token del QR (el anterior deja de funcionar). */
export const POST = handler<{ params: Promise<{ campaignId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "org.idok.dashboard", strict: true });
  const { campaignId } = await params;
  return NextResponse.json(await rotateToken({ userId: s.sub, role: s.role }, campaignId));
});
