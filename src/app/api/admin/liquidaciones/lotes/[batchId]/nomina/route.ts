import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { exportBatch } from "@/modules/retention/application/monthly-service";

/**
 * Nómina de pago del lote.
 *   ?formato=bci (por defecto): Excel para "Pago de Nóminas en Línea" de BCI.
 *   ?formato=csv: CSV genérico (respaldo o conciliación).
 * Cabeceras de aviso: cuentas faltantes, bancos no reconocidos y falta de
 * BCI_CHARGE_ACCOUNT (la cuenta de cargo queda vacía en el archivo).
 */
export const GET = handler<{ params: Promise<{ batchId: string }> }>(async (req, { params }) => {
  const s = await requireSession(req, { permission: "finance.billing", strict: true });
  const { batchId } = await params;
  const format = req.nextUrl.searchParams.get("formato") === "csv" ? "csv" : "bci";
  const r = await exportBatch({ userId: s.sub, role: s.role }, batchId, format);
  const name = `nomina-${r.kind === "xlsx" ? "bci-" : ""}${batchId.slice(0, 8)}.${r.kind}`;
  return new NextResponse(new Uint8Array(r.body), {
    headers: {
      "content-type": r.kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
      "x-missing-accounts": r.missingAccounts.join(","),
      "x-unknown-banks": r.unknownBanks.join(","),
      "x-charge-account-missing": String(r.chargeAccountMissing),
    },
  });
});
