import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { computeF29 } from "@/modules/billing-sii/application/dte-service";

const Body = z.object({ issuer: z.enum(["SPA", "FOUNDATION"]), period: z.string() });

/** Recalcula el borrador F29 de un período (IVA proporcional, retenciones BHE y PPM). */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  const b = Body.parse(await req.json());
  await computeF29({ userId: s.sub, role: s.role }, b.issuer, b.period);
  return NextResponse.json({ ok: true });
});
