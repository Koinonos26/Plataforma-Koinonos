import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { checkoutPlan } from "@/modules/payments/application/payment-service";

/** Contrata un plan y devuelve cómo pagar la primera cuota (formulario, enlace o resultado). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "patient.payments" });
  const r = await checkoutPlan({ userId: s.sub, role: s.role }, await req.json());
  return NextResponse.json(r);
});
