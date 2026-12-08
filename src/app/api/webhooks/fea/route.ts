import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withSystemContext } from "@/lib/db/jobs";
import { verifyHmacSignature } from "@/lib/security/webhook";
import { FEA_WEBHOOK_TOLERANCE_SECONDS } from "@/lib/fea/provider";

/**
 * Confirmación de firma electrónica avanzada de recetas retenidas y cheque.
 * Autenticación: cabeceras `x-fea-timestamp` (segundos Unix) y
 * `x-fea-signature: sha256=<hex>` = HMAC-SHA256(FEA_WEBHOOK_SECRET, "<timestamp>.<cuerpo crudo>").
 * Idempotente: una receta tiene a lo sumo una firma.
 */
const Body = z.object({
  prescriptionId: z.uuid(),
  provider: z.string().trim().min(2).max(60),
  signatureRef: z.string().trim().min(4).max(200),
  signedDocumentSha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  status: z.enum(["SIGNED", "REJECTED"]),
});

export async function POST(req: NextRequest) {
  const secret = process.env.FEA_WEBHOOK_SECRET;
  if (!secret || secret.length < 32) return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  const raw = await req.text();
  const ts = req.headers.get("x-fea-timestamp") ?? "";
  const sig = req.headers.get("x-fea-signature") ?? "";
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!/^\d{10}$/.test(ts) || !(age <= FEA_WEBHOOK_TOLERANCE_SECONDS) || !verifyHmacSignature(`${ts}.${raw}`, sig, secret, { prefix: "sha256=" })) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(JSON.parse(raw));
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  // Un rechazo (el médico no firmó) deja la receta PENDIENTE_FEA: no es dispensable.
  if (body.status === "REJECTED") return NextResponse.json({ ok: true, recorded: false });
  try {
    const recorded = await withSystemContext(async (tx) => {
      const r = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT clinical_core.record_prescription_signature(${body.prescriptionId}::uuid, ${body.provider}, ${body.signatureRef}, ${body.signedDocumentSha256}) AS ok`;
      return r[0]?.ok ?? false;
    });
    return NextResponse.json({ ok: true, recorded });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/RX_NOT_FOUND|RX_FEA_NOT_REQUIRED/.test(msg)) return NextResponse.json({ error: "NOT_APPLICABLE" }, { status: 422 });
    console.error("[webhooks/fea] error", msg);
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
