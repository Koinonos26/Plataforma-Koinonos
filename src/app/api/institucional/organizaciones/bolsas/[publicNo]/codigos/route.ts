import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { issueCodes } from "@/modules/pastoral-pae/application/bag-service";

/** Emite códigos de acceso. Se entregan en claro solo en esta respuesta. */
export const POST = handler<{ params: Promise<{ publicNo: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "org.pae.manage", strict: true });
  const { publicNo } = await params;
  const codes = await issueCodes({ userId: s.sub, role: s.role }, Number(publicNo), await req.json());
  return NextResponse.json({ codes }, { status: 201, headers: { "cache-control": "no-store" } });
});
