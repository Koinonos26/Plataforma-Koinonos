import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { setUnitMerge } from "@/modules/org-idok/application/idok-service";

/** Define (o quita) la unidad destino cuando una unidad no alcanza k = 5. */
export const POST = handler<{ params: Promise<{ campaignId: string }> }>(async (req) => {
  const s = await requireSession(req, { permission: "org.idok.dashboard", strict: true });
  return NextResponse.json(await setUnitMerge({ userId: s.sub, role: s.role }, await req.json()));
});
