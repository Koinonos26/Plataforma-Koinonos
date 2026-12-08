/**
 * Escritura en la bitácora WORM (audit_core.audit_logs).
 *
 * La aplicación no puede insertar directamente: solo llama a
 * audit_core.append(), que toma el actor y el rol del contexto RLS de la
 * transacción. Por eso se llama dentro de withRlsContext.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { AuditModule } from "@/generated/prisma/enums";

export interface AuditEntry {
  module: AuditModule;
  action: string;
  entityType: string;
  entityId: string;
  beforeHash?: string | null;
  afterHash?: string | null;
  /** Sin datos personales ni clínicos: solo identificadores y códigos. */
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
}

export async function appendAudit(tx: Prisma.TransactionClient, e: AuditEntry): Promise<string> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT audit_core.append(
      ${e.module}::audit_core."AuditModule", ${e.action}, ${e.entityType}, ${e.entityId},
      ${e.beforeHash ?? null}, ${e.afterHash ?? null}, ${JSON.stringify(e.metadata ?? {})}::jsonb,
      ${e.ipHash ?? null}) AS id`;
  return rows[0]!.id;
}
