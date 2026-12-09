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
      { status: ok ? "ok" : "migraciones-pendientes", db_ms: Date.now() - started, ...stagingChecks() },
      { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ status: "sin-base" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}

/**
 * Solo en pruebas: indica si cada integración tiene sus variables con el formato
 * esperado (sí/no). Nunca muestra los valores.
 */
function stagingChecks() {
  if (process.env.APP_ENV !== "staging") return {};
  const e = process.env;
  const yes = (b: boolean) => (b ? "sí" : "no");
  return {
    video: {
      direccion_wss: yes(/^wss:\/\/[^\s/]+/.test(e.LIVEKIT_URL ?? "")),
      llave_api: yes(/^API\w{6,}$/.test(e.LIVEKIT_API_KEY ?? "")),
      secreto: yes((e.LIVEKIT_API_SECRET ?? "").length >= 20),
    },
    ayuda: { whatsapp: yes(/^\d{8,15}$/.test((e.SUPPORT_WHATSAPP_E164 ?? "").replace(/\D/g, ""))), correo: yes(/^[^@\s]+@[^@\s]+$/.test(e.SUPPORT_EMAIL ?? "")) },
    whatsapp_business: yes(!!e.WHATSAPP_PHONE_NUMBER_ID && !!e.WHATSAPP_ACCESS_TOKEN),
  };
}
