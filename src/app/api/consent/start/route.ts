import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { ConsentError, startConsent } from "@/modules/patient-portal/application/consent-service";
import { PhoneCl } from "@/modules/identity/domain/schemas";

const Input = z.object({
  patientId: z.uuid(),
  signerRole: z.enum(["PATIENT", "LEGAL_REPRESENTATIVE", "MINOR_ASSENT"]),
  assentPhone: PhoneCl.optional(),
});

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.consent.sign", strict: true });
  const i = Input.parse(await req.json());
  try {
    const r = await startConsent({ userId: claims.sub, role: claims.role }, i.patientId, i.signerRole, {
      ip: requestMeta(req).ip,
      assentPhoneE164: i.assentPhone,
    });
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    if (e instanceof ConsentError) throw new HttpError(409, e.code);
    throw e;
  }
});
