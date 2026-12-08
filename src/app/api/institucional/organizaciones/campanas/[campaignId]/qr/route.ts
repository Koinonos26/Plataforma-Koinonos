import { NextResponse } from "next/server";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { getCampaign, qrSvg } from "@/modules/org-idok/application/idok-service";

/** QR en SVG para imprimir (afiche "Right On Site"). Solo administración. */
export const GET = handler<{ params: Promise<{ campaignId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "org.idok.dashboard" });
  const { campaignId } = await params;
  const c = await getCampaign({ userId: s.sub, role: s.role }, campaignId);
  if (!c.qrToken) throw new HttpError(403, "FORBIDDEN");
  const svg = await qrSvg(c.qrToken, process.env.APP_URL ?? req.nextUrl.origin);
  return new NextResponse(svg, {
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "private, no-store",
      "content-disposition": `inline; filename="idok-qr.svg"`,
    },
  });
});
