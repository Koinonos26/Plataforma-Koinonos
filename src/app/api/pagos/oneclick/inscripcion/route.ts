import type { NextRequest } from "next/server";
import { returnToPortal } from "@/modules/payments/infrastructure/return-page";
import { z } from "zod";
import { finishCardInscription } from "@/modules/payments/application/payment-service";

/**
 * response_url de la inscripción Oneclick. Transbank devuelve TBK_TOKEN (GET o
 * POST); la inscripción se confirma con la API. Si venía una cuota esperando
 * (?pago=), se cobra de inmediato.
 */
async function handle(req: NextRequest) {
  let token = req.nextUrl.searchParams.get("TBK_TOKEN");
  if (!token && req.method === "POST") token = new URLSearchParams(await req.text()).get("TBK_TOKEN");
  const pago = z.uuid().safeParse(req.nextUrl.searchParams.get("pago"));
  let result = "tarjeta-rechazada";
  if (token) {
    try {
      const r = await finishCardInscription(token, pago.success ? pago.data : null);
      result = !r.ok ? "tarjeta-rechazada" : r.payment === "PAID" ? "ok" : r.payment === "FAILED" ? "rechazado" : "tarjeta-ok";
    } catch (e) {
      console.error("[pagos/oneclick] inscripción", e instanceof Error ? e.message : e);
      result = "revisar";
    }
  }
  return returnToPortal(result);
}

export const GET = handle;
export const POST = handle;
