import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { PortalError, submitRom } from "@/modules/patient-portal/application/patient-service";

/** El paciente responde un cuestionario ROM. La base calcula puntaje y alertas. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "patient.rom.answer" });
  const id = z.uuid().parse((await params).id);
  const { items } = z.object({ items: z.array(z.number().int().min(0).max(5)).min(4).max(12) }).parse(await req.json());
  try {
    const r = await submitRom({ userId: claims.sub, role: claims.role }, id, items);
    // Al paciente no se le muestran las alertas: se le confirma el envío.
    return NextResponse.json({ ok: true, followUp: r.alerts.length > 0 });
  } catch (e) {
    if (e instanceof PortalError) throw new HttpError(409, e.code);
    throw e;
  }
});
