/**
 * Panel de operaciones: incidencias de envío (WhatsApp con error permanente o
 * reintentos agotados, correo fallido, paciente sin contacto) y estado de la
 * bandeja de avisos. Solo ADMIN y SUPER_ADMIN (RLS ops_read / outbox_admin_read).
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { appendAudit } from "@/modules/audit/application/append";

export type OpsCtx = RlsContext & { userId: string };

export const incidentLabel: Record<string, string> = {
  WHATSAPP_PERMANENT_ERROR: "WhatsApp: error permanente (respaldo por correo)",
  WHATSAPP_RETRIES_EXHAUSTED: "WhatsApp: reintentos agotados (respaldo por correo)",
  EMAIL_FAILED: "Correo fallido",
  NO_CONTACT: "Sin datos de contacto",
};

export async function opsOverview(ctx: OpsCtx) {
  return withRlsContext(ctx, async (tx) => {
    const [open, byStatus] = await Promise.all([
      tx.opsIncident.findMany({ where: { resolvedAt: null }, orderBy: { createdAt: "desc" }, take: 100 }),
      tx.$queryRaw<{ status: string; n: number }[]>`
        SELECT status, count(*)::int AS n FROM clinical_core.notification_outbox
         WHERE created_at > now() - interval '7 days' GROUP BY status ORDER BY status`,
    ]);
    return {
      open: open.map((i) => ({ id: i.id, kind: i.kind, label: incidentLabel[i.kind] ?? i.kind, detail: i.detail, refId: i.refId, createdAt: i.createdAt })),
      outbox7d: byStatus,
    };
  });
}

export async function resolveIncident(ctx: OpsCtx, id: string): Promise<boolean> {
  const incidentId = z.uuid().parse(id);
  return withRlsContext(ctx, async (tx) => {
    const r = await tx.opsIncident.updateMany({ where: { id: incidentId, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedBy: ctx.userId } });
    if (r.count === 1) {
      await appendAudit(tx, { module: "SECURITY_ACCESS", action: "OPS_INCIDENT_RESOLVED", entityType: "ops_incident", entityId: incidentId });
    }
    return r.count === 1;
  });
}
