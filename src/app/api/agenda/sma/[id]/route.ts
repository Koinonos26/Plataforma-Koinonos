import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { enrollSma } from "@/modules/scheduling/application/sma-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "patient.agenda", strict: true });
  const smaId = z.uuid().parse((await params).id);
  const b = z.object({ patientId: z.uuid(), planId: z.uuid() }).parse(await req.json());
  return NextResponse.json(await enrollSma({ userId: claims.sub, role: claims.role }, b.patientId, smaId, { planId: b.planId }), { status: 201 });
});
