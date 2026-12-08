import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { registerCaf } from "@/modules/billing-sii/application/dte-service";

const Body = z.object({ issuer: z.enum(["SPA", "FOUNDATION"]), xml: z.string().min(200).max(200_000) });

/** Carga de un CAF (XML del SII). Se valida, se cifra y queda disponible para timbrar. */
export const POST = handler(async (req) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  const b = Body.parse(await req.json());
  return NextResponse.json(await registerCaf({ userId: s.sub, role: s.role }, b.issuer, b.xml));
});
