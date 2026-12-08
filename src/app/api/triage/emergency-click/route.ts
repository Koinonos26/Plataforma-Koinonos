import { NextResponse } from "next/server";
import { z } from "zod";
import { recordEmergencyClick } from "@/modules/triage/application/submit-triage";
import { handler } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";

/** Trazabilidad de la derivación de urgencia (*4141, Salud Responde, 131). */
export const POST = handler(async (req) => {
  const { line } = z.object({ line: z.enum(["*4141", "600 360 7777", "131"]) }).parse(await req.json());
  const ok = await recordEmergencyClick(req.cookies.get(COOKIE.triage)?.value, line);
  return NextResponse.json({ ok });
});
