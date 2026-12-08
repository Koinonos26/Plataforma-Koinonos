import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { issuePrescription } from "@/modules/clinical/application/chart-service";

/** Receta simple, retenida o cheque (solo médicos con RNPI verificado; la base lo vuelve a exigir). Retenida y cheque quedan pendientes de FEA. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.prescribe", strict: true });
  const patientId = z.uuid().parse((await params).id);
  return NextResponse.json(await issuePrescription({ userId: claims.sub, role: claims.role }, patientId, await req.json()), { status: 201 });
});
