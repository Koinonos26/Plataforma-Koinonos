import { NextResponse } from "next/server";
import { z } from "zod";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { quoteForPatient } from "@/modules/patient-portal/application/patient-service";
import { plans, type PlanCode } from "@/config/koinonos.config";

const codes = Object.keys(plans) as [PlanCode, ...PlanCode[]];

export const GET = handler(async (req) => {
  const claims = await requireSession(req, { permission: "patient.plans.quote" });
  const q = z
    .object({ patientId: z.uuid(), plans: z.string().transform((s) => s.split(",")).pipe(z.array(z.enum(codes)).min(1).max(10)) })
    .parse(Object.fromEntries(req.nextUrl.searchParams));
  const quotes = await quoteForPatient({ userId: claims.sub, role: claims.role }, q.patientId, q.plans);
  return NextResponse.json({ quotes });
});
