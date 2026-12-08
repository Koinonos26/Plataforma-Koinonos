import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { lookupHash } from "@/lib/security/crypto";
import { downloadArcopExport } from "@/modules/clinical/application/fhir-export";

/** Descarga de la copia de la ficha (derecho de acceso o portabilidad). */
export const GET = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "patient.arcop.request", strict: true });
  const id = z.uuid().parse((await params).id);
  const out = await downloadArcopExport({ userId: claims.sub, role: claims.role }, id, lookupHash(requestMeta(req).ip, "audit:ip"));
  return new NextResponse(out.json, {
    headers: {
      "content-type": "application/fhir+json; charset=utf-8",
      "content-disposition": `attachment; filename="mi-ficha-koinonos.fhir.json"`,
      "cache-control": "no-store",
      "x-content-sha256": out.sha256,
    },
  });
});
