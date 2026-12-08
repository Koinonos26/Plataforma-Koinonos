import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { lookupHash } from "@/lib/security/crypto";
import { resolveArcop } from "@/modules/clinical/application/fhir-export";

/** Respuesta del director médico a una solicitud ARCOP (genera la copia FHIR si corresponde). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.arcop.manage", strict: true });
  const id = z.uuid().parse((await params).id);
  const b = z.object({
    status: z.enum(["IN_REVIEW", "FULFILLED", "PARTIALLY_FULFILLED"]),
    responseNote: z.string().trim().min(5).max(2000),
  }).parse(await req.json());
  return NextResponse.json(await resolveArcop({ userId: claims.sub, role: claims.role }, id, b, lookupHash(requestMeta(req).ip, "audit:ip")));
});
