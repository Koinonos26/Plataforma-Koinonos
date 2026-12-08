import type { NextRequest } from "next/server";
import { returnToPortal } from "@/modules/payments/infrastructure/return-page";
import { handleWebpayReturn } from "@/modules/payments/application/payment-service";

/**
 * return_url de Webpay Plus. Transbank vuelve por GET o POST con token_ws
 * (flujo normal), TBK_TOKEN (anulado) o solo TBK_ORDEN_COMPRA (expirado).
 * El resultado se confirma con la API (commit), no con estos parámetros.
 * Por eso esta ruta no exige sesión ni CSRF: está en /api/pagos/ y solo
 * acepta tokens que la plataforma emitió.
 */
async function params(req: NextRequest): Promise<URLSearchParams> {
  if (req.method === "POST") {
    const ct = req.headers.get("content-type") ?? "";
    if (ct.includes("application/x-www-form-urlencoded")) return new URLSearchParams(await req.text());
  }
  return req.nextUrl.searchParams;
}

async function handle(req: NextRequest) {
  const p = await params(req);
  let status = "UNKNOWN";
  try {
    const r = await handleWebpayReturn({ tokenWs: p.get("token_ws"), tbkToken: p.get("TBK_TOKEN"), buyOrder: p.get("TBK_ORDEN_COMPRA") });
    status = r.status;
  } catch (e) {
    console.error("[pagos/webpay] retorno", e instanceof Error ? e.message : e);
  }
  const result = { PAID: "ok", FAILED: "rechazado", UNKNOWN: "revisar" }[status] ?? "revisar";
  return returnToPortal(result);
}

export const GET = handle;
export const POST = handle;
