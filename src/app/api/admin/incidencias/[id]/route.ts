import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { resolveIncident } from "@/modules/operations/application/ops-service";

/** Marca una incidencia de operaciones como resuelta (ADMIN / SUPER_ADMIN). */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "admin.users", strict: true });
  const id = z.uuid().parse((await params).id);
  if (!(await resolveIncident({ userId: claims.sub, role: claims.role }, id))) throw new HttpError(404, "NOT_FOUND");
  return NextResponse.json({ ok: true });
});
