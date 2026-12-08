import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requestMeta, requireSession } from "@/modules/identity/infrastructure/next-session";
import { ConsentError, signConsent } from "@/modules/patient-portal/application/consent-service";

const Input = z.object({ consentId: z.uuid(), challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/) });

export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.consent.sign", strict: true });
  const i = Input.parse(await req.json());
  try {
    await signConsent({ userId: claims.sub, role: claims.role }, i.consentId, i.challengeId, i.code, requestMeta(req));
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ConsentError) {
      throw new HttpError(e.code === "OTP_INVALID" ? 400 : 409, e.code, e.attemptsLeft !== undefined ? { attemptsLeft: e.attemptsLeft } : {});
    }
    throw e;
  }
});
