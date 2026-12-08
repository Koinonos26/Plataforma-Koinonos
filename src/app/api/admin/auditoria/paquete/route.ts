import { NextResponse } from "next/server";
import { handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { exportPackage } from "@/modules/audit/application/packages";
import { isAuditPackage, parsePeriod } from "@/modules/audit/domain/packages";

/**
 * Paquete de auditoría en ZIP. ?tipo=SANITARIA|EDUCACIONAL|TRIBUTARIA|PRIVACIDAD
 * &desde=AAAA-MM-DD&hasta=AAAA-MM-DD (por defecto, los últimos 12 meses; máximo 3 años).
 * La cabecera x-package-sha256 lleva el hash del ZIP, el mismo que queda en la bitácora.
 */
export const GET = handler(async (req) => {
  const s = await requireSession(req, { permission: "audit.read", strict: true });
  const q = req.nextUrl.searchParams;
  const tipo = q.get("tipo") ?? "";
  const period = parsePeriod(q.get("desde"), q.get("hasta"));
  if (!isAuditPackage(tipo) || !period) {
    return NextResponse.json({ error: "Indica un paquete válido y un periodo de hasta 3 años (desde anterior a hasta)." }, { status: 422 });
  }
  const r = await exportPackage({ userId: s.sub, role: s.role }, tipo, period.from, period.to);
  const name = `koinonos-auditoria-${tipo.toLowerCase()}-${period.from.toISOString().slice(0, 10)}_${period.to.toISOString().slice(0, 10)}.zip`;
  return new NextResponse(new Uint8Array(r.zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
      "x-package-sha256": r.sha256,
      "x-chain-ok": String(r.manifest.chainOk),
    },
  });
});
