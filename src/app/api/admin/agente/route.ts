import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { requestDailyReport } from "@/modules/agent/application/daily-report";

/** Genera ahora el informe del agente de gestión (ADMIN / SUPER_ADMIN). Solo lectura de datos. */
export const POST = handler(async (req) => {
  const claims = await requireSession(req, { permission: "admin.users", strict: true });
  const r = await requestDailyReport({ userId: claims.sub, role: claims.role });
  return NextResponse.json({ ok: true, runId: r.runId, status: r.status });
});
