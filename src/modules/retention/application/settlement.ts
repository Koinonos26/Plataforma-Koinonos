/**
 * Liquidación al especialista y boleta exenta de cada prestación ejecutada.
 *
 * Se llama dentro de la misma transacción que cambia el estado de la cita
 * (realizada, inasistencia, cancelación tardía), con el contexto del propio
 * profesional o de SYSTEM. billing.record_settlement elige el porcentaje y la
 * retención según el perfil del especialista: la aplicación informa la base
 * (valor íntegro de la boleta de la prestación, sin descontar pasarela) y los
 * parámetros vigentes de la escalera. Si el plan PRIVATE todavía no ha
 * recaudado lo suficiente para cubrir la línea (cuota PAT fallida o
 * contracargo), la base la deja en estado HELD hasta que se recupere.
 */
import type { Prisma } from "@/generated/prisma/client";
import { specialistCompensation as sc, type ServiceKind } from "@/config/koinonos.config";
import { kindLabel } from "@/modules/scheduling/domain/agenda";
import { bheRetentionPct, boletaForSession, shareByLevel } from "../domain/wallet";

export interface SettlementResult {
  appointmentId: string;
  settlementId: string | null;
  boletaId: string | null;
  /** Base de honorarios: valor íntegro de la boleta de la prestación. */
  baseClp: number;
  accrualStatus: "ACCRUED" | "HELD" | null;
}

export async function settleAppointment(tx: Prisma.TransactionClient, appointmentId: string, now = new Date()): Promise<SettlementResult> {
  const a = await tx.appointment.findUnique({
    where: { id: appointmentId },
    select: { id: true, status: true, serviceKind: true, sessionNumber: true, carePlan: { select: { planCode: true } } },
  });
  if (!a) return { appointmentId, settlementId: null, boletaId: null, baseClp: 0, accrualStatus: null };
  if (!["COMPLETED", "NO_SHOW", "CANCELLED_LATE"].includes(a.status)) {
    return { appointmentId, settlementId: null, boletaId: null, baseClp: 0, accrualStatus: null };
  }
  const kind = a.serviceKind as ServiceKind;
  const plan = a.carePlan;
  const base = plan ? boletaForSession(plan.planCode, kind) : 0;

  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT billing.record_settlement(
      ${a.id}::uuid, ${base}::int,
      ${shareByLevel.BASE}::numeric, ${shareByLevel.SENIOR}::numeric, ${shareByLevel.LEADER}::numeric,
      ${bheRetentionPct(now.getFullYear())}::numeric, ${sc.professionalSocietyRetentionPct}::numeric) AS id`;
  const settlementId = rows[0]?.id ?? null;
  let accrualStatus: SettlementResult["accrualStatus"] = null;
  if (settlementId) {
    const st = await tx.specialistSettlementLine.findUnique({ where: { id: settlementId }, select: { accrualStatus: true } });
    accrualStatus = (st?.accrualStatus as SettlementResult["accrualStatus"]) ?? null;
  }

  let boletaId: string | null = null;
  if (a.status === "COMPLETED" && base > 0) {
    const description = `${kindLabel[kind] ?? kind}, sesión ${a.sessionNumber}`;
    const b = await tx.$queryRaw<{ id: string }[]>`SELECT billing.queue_session_boleta(${a.id}::uuid, ${base}::int, ${description}) AS id`;
    boletaId = b[0]?.id ?? null;
  }
  return { appointmentId: a.id, settlementId, boletaId, baseClp: base, accrualStatus };
}
