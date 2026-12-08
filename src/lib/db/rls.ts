/**
 * Contexto de Row Level Security.
 *
 * PostgreSQL decide qué filas ve cada consulta según tres variables de
 * transacción: app.user_id, app.role y app.org_id. La base verifica que el
 * rol esté efectivamente asignado al usuario en platform.user_roles, por lo
 * que un error en la aplicación no puede escalar privilegios.
 *
 * Uso:
 *   const notas = await withRlsContext(
 *     { userId: session.userId, role: "PSYCHIATRIST" },
 *     (tx) => tx.clinicalNote.findMany({ where: { patientId } }),
 *   );
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { UserRole } from "@/generated/prisma/enums";
import { prisma } from "./prisma";

/** 'SYSTEM' solo funciona si la conexión pertenece a koinonos_jobs. */
export const RlsRole = z.union([z.enum(UserRole), z.literal("SYSTEM")]);
export type RlsRole = z.infer<typeof RlsRole>;

export const RlsContext = z.object({
  userId: z.uuid().optional(),
  role: RlsRole,
  orgId: z.uuid().optional(),
});
export type RlsContext = z.infer<typeof RlsContext>;

/**
 * Ejecuta `fn` en una transacción con el contexto RLS fijado con
 * set_config(..., true): las variables mueren al terminar la transacción,
 * así no se filtran entre solicitudes que comparten conexión del pool.
 */
export async function withRlsContext<T>(
  ctx: RlsContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { timeoutMs?: number },
): Promise<T> {
  const c = RlsContext.parse(ctx);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${c.userId ?? ""}, true),
                                  set_config('app.role', ${c.role}, true),
                                  set_config('app.org_id', ${c.orgId ?? ""}, true)`;
      return fn(tx);
    },
    { timeout: options?.timeoutMs ?? 10_000 },
  );
}
