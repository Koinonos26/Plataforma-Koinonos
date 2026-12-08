import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { startCardInscription } from "@/modules/payments/application/payment-service";

/** Inscribe (o reemplaza) la tarjeta para el cobro automático de cuotas (Oneclick). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "patient.payments" });
  return NextResponse.json({ redirect: await startCardInscription({ userId: s.sub, role: s.role }) });
});
