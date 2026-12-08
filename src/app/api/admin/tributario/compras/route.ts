import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { addPurchase } from "@/modules/billing-sii/application/dte-service";

/** Documento de compra del mes para el crédito fiscal del F29. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  await addPurchase({ userId: s.sub, role: s.role }, await req.json());
  return NextResponse.json({ ok: true });
});
