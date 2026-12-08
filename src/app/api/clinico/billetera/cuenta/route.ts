import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { savePayoutAccount } from "@/modules/retention/application/monthly-service";

/** El profesional registra la cuenta donde recibe el líquido de su liquidación. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "clinical.wallet", strict: true });
  return NextResponse.json(await savePayoutAccount({ userId: s.sub, role: s.role }, await req.json()));
});
