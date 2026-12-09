import { NextResponse } from "next/server";
import { handler, HttpError, requireSession } from "@/modules/identity/infrastructure/next-session";
import { setStatusShare, StatusShareError } from "@/modules/institutions/application/institution-service";

/**
 * Autoriza o retira que una institución (colegio o empleador por el que llegó)
 * vea el estado de atención: hora agendada, en atención o alta.
 * Solo el paciente adulto o el representante legal del menor.
 */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.portal", strict: true });
  try {
    await setStatusShare({ userId: claims.sub, role: claims.role }, await req.json());
  } catch (e) {
    if (e instanceof StatusShareError) {
      throw e.code === "FORBIDDEN"
        ? new HttpError(403, "FORBIDDEN")
        : new HttpError(422, "ORG_NOT_LINKED", { message: "Esa institución no está vinculada a esta ficha." });
    }
    throw e;
  }
  return NextResponse.json({ ok: true });
});
