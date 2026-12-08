import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { startPrescriptionSigning } from "@/modules/clinical/application/chart-service";

/** Reenvía al proveedor FEA una receta retenida o cheque que quedó pendiente de firma. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.prescribe", strict: true });
  const id = z.uuid().parse((await params).id);
  return NextResponse.json(await startPrescriptionSigning({ userId: claims.sub, role: claims.role }, id));
});
