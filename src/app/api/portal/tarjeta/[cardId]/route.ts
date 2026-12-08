import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { removeCard } from "@/modules/payments/application/payment-service";

/** Da de baja la tarjeta inscrita (en Transbank y en la plataforma). POST: el cliente solo envía GET/POST. */
export const POST = handler<{ params: Promise<{ cardId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "patient.payments" });
  const { cardId } = await params;
  await removeCard({ userId: s.sub, role: s.role }, z.uuid().parse(cardId));
  return NextResponse.json({ ok: true });
});
