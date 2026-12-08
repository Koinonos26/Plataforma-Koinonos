import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { reviewInvoice } from "@/modules/retention/application/monthly-service";

/** Finanzas aprueba o rechaza un documento que quedó en revisión manual. */
export const POST = handler<{ params: Promise<{ invoiceId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  const { invoiceId } = await params;
  return NextResponse.json(await reviewInvoice({ userId: s.sub, role: s.role }, invoiceId, await req.json()));
});
