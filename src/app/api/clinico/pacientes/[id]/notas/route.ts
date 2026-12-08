import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { createNote } from "@/modules/clinical/application/chart-service";

export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.write", strict: true });
  const patientId = z.uuid().parse((await params).id);
  const body = z.object({ note: z.unknown(), appointmentId: z.uuid().nullish(), sign: z.boolean().default(false) }).parse(await req.json());
  const r = await createNote({ userId: claims.sub, role: claims.role }, patientId, body.note, { appointmentId: body.appointmentId ?? null, sign: body.sign });
  return NextResponse.json(r, { status: 201 });
});
