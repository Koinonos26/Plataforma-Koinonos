import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { resolveDiagnosis } from "@/modules/clinical/application/chart-service";

/** Marca un diagnóstico como resuelto (no se borra: queda en la historia). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  await resolveDiagnosis({ userId: claims.sub, role: claims.role }, z.uuid().parse((await params).id));
  return NextResponse.json({ ok: true });
});
