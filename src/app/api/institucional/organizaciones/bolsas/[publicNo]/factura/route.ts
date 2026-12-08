import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { blindInvoiceLine } from "@/modules/pastoral-pae/application/bag-service";

/** Glosa de factura ciega del período. La base la restringe a Finanzas y administración. */
export const POST = handler<{ params: Promise<{ publicNo: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { strict: true });
  const { publicNo } = await params;
  return NextResponse.json(await blindInvoiceLine({ userId: s.sub, role: s.role }, Number(publicNo), await req.json()));
});
