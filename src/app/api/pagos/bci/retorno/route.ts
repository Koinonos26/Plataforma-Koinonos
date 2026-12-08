import type { NextRequest } from "next/server";
import { returnToPortal } from "@/modules/payments/infrastructure/return-page";
import { handleBciReturn } from "@/modules/payments/application/payment-service";
import { BUY_ORDER_RE } from "@/modules/payments/domain/payments";

/**
 * returnUrl / cancelUrl de Bci Pagos (Hosted Checkout). El estado se lee con
 * RETRIEVE ORDER desde el servidor; resultIndicator no basta para confirmar.
 */
async function handle(req: NextRequest) {
  const orden = req.nextUrl.searchParams.get("orden") ?? "";
  const cancelled = req.nextUrl.searchParams.get("cancelado") === "1";
  let result = "revisar";
  if (BUY_ORDER_RE.test(orden)) {
    try {
      const r = await handleBciReturn(orden, cancelled);
      result = { PAID: "ok", FAILED: cancelled ? "anulado" : "rechazado", PENDING: "pendiente", UNKNOWN: "revisar" }[r.status];
    } catch (e) {
      console.error("[pagos/bci] retorno", e instanceof Error ? e.message : e);
    }
  }
  return returnToPortal(result);
}

export const GET = handle;
export const POST = handle;
