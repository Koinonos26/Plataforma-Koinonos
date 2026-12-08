import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createCampaign } from "@/modules/org-idok/application/idok-service";

/** Crea una campaña IDOK-42 con sus unidades (solo administración de Koinonos; lo exige la base). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "org.idok.dashboard", strict: true });
  return NextResponse.json(await createCampaign({ userId: s.sub, role: s.role }, await req.json()), { status: 201 });
});
