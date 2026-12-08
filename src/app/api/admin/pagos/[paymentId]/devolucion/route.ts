import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { refundPayment } from "@/modules/payments/application/payment-service";

/** Devolución total o parcial (Finanzas). Deja las Notas de Crédito 61 en cola. */
export const POST = handler<{ params: Promise<{ paymentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  const { paymentId } = await params;
  const r = await refundPayment({ userId: s.sub, role: s.role }, z.uuid().parse(paymentId), await req.json());
  return NextResponse.json(r);
});
