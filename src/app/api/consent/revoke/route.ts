import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { ConsentError, revokeConsent } from "@/modules/patient-portal/application/consent-service";

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.consent.sign", strict: true });
  const { consentId } = z.object({ consentId: z.uuid() }).parse(await req.json());
  try {
    await revokeConsent({ userId: claims.sub, role: claims.role }, consentId, requestMeta(req).ip);
  } catch (e) {
    if (e instanceof ConsentError) throw new HttpError(404, e.code);
    throw e;
  }
  return NextResponse.json({ ok: true });
});
