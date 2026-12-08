import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { lookupHash } from "@/lib/security/crypto";
import { exportPatientBundle } from "@/modules/clinical/application/fhir-export";

/** Bundle HL7 FHIR R4 (Core-CL) de la ficha, para derivación o interoperabilidad. */
export const GET = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "clinical.record.read", strict: true });
  const id = z.uuid().parse((await params).id);
  const out = await exportPatientBundle({ userId: claims.sub, role: claims.role }, id, lookupHash(requestMeta(req).ip, "audit:ip"));
  return new NextResponse(out.json, {
    headers: {
      "content-type": "application/fhir+json; charset=utf-8",
      "content-disposition": `attachment; filename="ficha-${id.slice(0, 8)}.fhir.json"`,
      "cache-control": "no-store",
      "x-content-sha256": out.sha256,
    },
  });
});
