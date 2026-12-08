import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/security/crypto";
import { verifyHmacSignature } from "@/lib/security/webhook";
import { handleWhatsAppDeliveryFailure } from "@/modules/retention/application/jobs";

/**
 * Webhook de estados de WhatsApp Cloud API (Meta).
 *  GET:  verificación de la suscripción (hub.verify_token = WHATSAPP_WEBHOOK_VERIFY_TOKEN).
 *  POST: firma `x-hub-signature-256: sha256=<hex>` con el App Secret (WHATSAPP_APP_SECRET).
 * Un estado "failed" sobre un mensaje con wamid no se reintenta por WhatsApp
 * (regla 6): respaldo automático por correo e incidencia en operaciones.
 */
export async function GET(req: NextRequest) {
  const u = req.nextUrl.searchParams;
  const token = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  if (token && u.get("hub.mode") === "subscribe" && safeEqual(u.get("hub.verify_token") ?? "", token)) {
    return new NextResponse(u.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
}

interface StatusEvent {
  id?: string;
  status?: string;
  errors?: { code?: number; title?: string }[];
}

export async function POST(req: NextRequest) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  const raw = await req.text();
  if (!verifyHmacSignature(raw, req.headers.get("x-hub-signature-256") ?? "", secret, { prefix: "sha256=" })) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }
  let statuses: StatusEvent[] = [];
  try {
    const body = JSON.parse(raw) as { entry?: { changes?: { value?: { statuses?: StatusEvent[] } }[] }[] };
    statuses = (body.entry ?? []).flatMap((e) => (e.changes ?? []).flatMap((c) => c.value?.statuses ?? []));
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  let handled = 0;
  for (const s of statuses) {
    if (s.status !== "failed" || typeof s.id !== "string") continue;
    const err = s.errors?.[0];
    const detail = `${err?.code ?? "sin código"} ${err?.title ?? ""}`.trim();
    try {
      if (await handleWhatsAppDeliveryFailure(s.id, detail)) handled += 1;
    } catch (e) {
      console.error("[webhooks/whatsapp] error", e instanceof Error ? e.message : e);
      return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
    }
  }
  // Meta espera 200 rápido; los demás estados (sent, delivered, read) no requieren acción.
  return NextResponse.json({ ok: true, handled });
}
