import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { queueB2bInvoice } from "@/modules/billing-sii/application/dte-service";

/** Factura B2B en cola (33 SpA / 34 Fundación), incluida la factura ciega de una bolsa pastoral. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  return NextResponse.json({ id: await queueB2bInvoice({ userId: s.sub, role: s.role }, await req.json()) });
});
