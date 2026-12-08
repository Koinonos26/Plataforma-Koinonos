import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { telemedicine } from "@/config/koinonos.config";

/**
 * Carga de prueba para medir el ancho de banda de bajada antes de entrar a la
 * sala. Bytes aleatorios (no comprimibles) y sin caché.
 */
export const GET = handler(async (req) => {
  await requireSession(req, { permission: "video.join" });
  return new NextResponse(new Uint8Array(randomBytes(telemedicine.preflight.testPayloadBytes)), {
    headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "content-encoding": "identity" },
  });
});
