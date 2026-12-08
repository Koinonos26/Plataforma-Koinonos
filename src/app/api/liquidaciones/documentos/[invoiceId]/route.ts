import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { invoiceFile } from "@/modules/retention/application/monthly-service";

/** Descarga del documento tributario: solo el profesional dueño o Finanzas (lo decide la base). */
export const GET = handler<{ params: Promise<{ invoiceId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { strict: true });
  const { invoiceId } = await params;
  const f = await invoiceFile({ userId: s.sub, role: s.role }, invoiceId);
  return new NextResponse(Buffer.from(f.bytes), {
    headers: {
      "content-type": f.mime,
      "content-disposition": `attachment; filename="${f.filename}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
