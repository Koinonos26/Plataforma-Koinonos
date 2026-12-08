import { NextResponse } from "next/server";
import { handler, requireSession, HttpError } from "@/modules/identity/infrastructure/next-session";
import { registerAdultPatient, registerMinorPatient, PortalError } from "@/modules/patient-portal/application/patient-service";
import { claimTriage } from "@/modules/triage/application/submit-triage";
import { COOKIE } from "@/lib/security/cookies";

/**
 * Crea la ficha administrativa: el PATIENT la propia; el GUARDIAN la de un NNA.
 * Si el visitante hizo el triaje antes de registrarse, se asocia a esta ficha.
 */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.portal", strict: true });
  const ctx = { userId: claims.sub, role: claims.role };
  let patientId: string;
  try {
    patientId = claims.role === "GUARDIAN"
      ? await registerMinorPatient(ctx, await req.json())
      : await registerAdultPatient(ctx, await req.json());
  } catch (e) {
    if (e instanceof PortalError) throw new HttpError(409, e.code);
    throw e;
  }
  const claimed = await claimTriage(req.cookies.get(COOKIE.triage)?.value, ctx, patientId);
  const res = NextResponse.json({ patientId, triageClaimed: claimed }, { status: 201 });
  if (claimed) res.cookies.delete(COOKIE.triage);
  return res;
});
