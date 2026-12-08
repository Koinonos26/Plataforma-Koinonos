import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { startPayment } from "@/modules/payments/application/payment-service";

const Body = z.object({ gateway: z.enum(["WEBPAY_PLUS", "ONECLICK", "KHIPU", "BCI_PAGOS"]) });

/** Paga a mano una cuota pendiente o rechazada. */
export const POST = handler<{ params: Promise<{ paymentId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "patient.payments" });
  const { paymentId } = await params;
  const { gateway } = Body.parse(await req.json());
  const redirect = await startPayment({ userId: s.sub, role: s.role }, z.uuid().parse(paymentId), gateway);
  return NextResponse.json({ redirect });
});
