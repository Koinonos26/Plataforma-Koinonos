import { NextResponse } from "next/server";
import { handler, HttpError, requireSession } from "@/modules/identity/infrastructure/next-session";
import { submitInvoice } from "@/modules/retention/application/monthly-service";

/**
 * Carga de la BHE o factura exenta (PDF o XML) con folio, monto bruto y RUT
 * emisor declarados. La base valida receptor (Koinonos SpA), monto exacto y
 * la ventana: hasta el día 4 a las 18:00 entra al Lote 1; del 5 al 9, al Lote 2.
 */
export const POST = handler<{ params: Promise<{ settlementId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "clinical.wallet", strict: true });
  const { settlementId } = await params;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) throw new HttpError(422, "VALIDATION", { message: "Adjunta el PDF o XML del documento." });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const declared = { folio: form.get("folio"), grossClp: form.get("grossClp"), issuerRut: form.get("issuerRut") };
  return NextResponse.json(await submitInvoice({ userId: s.sub, role: s.role }, settlementId, { bytes, name: file.name }, declared));
});
