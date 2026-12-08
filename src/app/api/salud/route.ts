import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";

/**
 * Chequeo de salud para el balanceador o el monitor externo.
 * Responde 200 si la aplicación llega a la base con el usuario de runtime y
 * las migraciones de Fase 5 están aplicadas; 503 en caso contrario.
 * No entrega datos, versiones de dependencias ni mensajes de error.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT to_regprocedure('audit_core.export_dataset(text, timestamptz, timestamptz)') IS NOT NULL AS ok`;
    const ok = rows[0]?.ok === true;
    return NextResponse.json(
      { status: ok ? "ok" : "migraciones-pendientes", db_ms: Date.now() - started },
      { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ status: "sin-base" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
