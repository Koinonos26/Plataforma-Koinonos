/**
 * Avisos dentro del portal (canal in-app de las reglas 5 y 6). Los crea el
 * proceso SYSTEM junto con cada aviso de la bandeja; el paciente o su
 * representante solo los lee y los marca como leídos (RLS: is_own_patient;
 * la columna read_at es la única que la aplicación puede actualizar).
 */
import { z } from "zod";
import { withRlsContext } from "@/lib/db/rls";
import type { UserCtx } from "./patient-service";

export interface PortalNotice {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  createdAt: Date;
  read: boolean;
}

export async function listNotifications(ctx: UserCtx, patientId: string, limit = 10): Promise<{ unread: number; items: PortalNotice[] }> {
  return withRlsContext(ctx, async (tx) => {
    const [rows, unread] = await Promise.all([
      tx.patientNotification.findMany({ where: { patientId }, orderBy: { createdAt: "desc" }, take: limit }),
      tx.patientNotification.count({ where: { patientId, readAt: null } }),
    ]);
    return {
      unread,
      items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, createdAt: r.createdAt, read: r.readAt !== null })),
    };
  });
}

export const MarkReadInput = z.object({ patientId: z.uuid(), ids: z.array(z.uuid()).min(1).max(50).optional() });

/** Marca como leídos los avisos indicados (o todos los del paciente). Devuelve cuántos cambió. */
export async function markNotificationsRead(ctx: UserCtx, raw: unknown): Promise<number> {
  const input = MarkReadInput.parse(raw);
  return withRlsContext(ctx, async (tx) => {
    const r = await tx.patientNotification.updateMany({
      where: { patientId: input.patientId, readAt: null, ...(input.ids ? { id: { in: input.ids } } : {}) },
      data: { readAt: new Date() },
    });
    return r.count;
  });
}
