import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { handleKhipuNotification } from "@/modules/payments/application/payment-service";
import { verifyKhipuSignature } from "@/modules/payments/domain/payments";

/**
 * Notificación de Khipu (API v3). Firma en `x-khipu-signature`
 * (t=<timestamp>,s=<base64 HMAC-SHA256(KHIPU_WEBHOOK_SECRET, "<t>.<cuerpo>")>),
 * verificada sobre el cuerpo crudo con ventana de 5 minutos. El aviso solo
 * dispara la consulta del pago a la API de Khipu.
 */
const Body = z.object({ payment_id: z.string().min(6).max(64).regex(/^[A-Za-z0-9_-]+$/) }).loose();

export async function POST(req: NextRequest) {
  const secret = process.env.KHIPU_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  const raw = await req.text();
  if (!verifyKhipuSignature(raw, req.headers.get("x-khipu-signature"), secret)) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(JSON.parse(raw));
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  try {
    const r = await handleKhipuNotification(body.payment_id, body);
    return NextResponse.json({ ok: true, result: r });
  } catch (e) {
    console.error("[webhooks/khipu]", e instanceof Error ? e.message : e);
    // 5xx: Khipu reintenta la notificación.
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
