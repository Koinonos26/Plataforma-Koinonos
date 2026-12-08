/**
 * Cliente de base de datos de los procesos programados.
 *
 * Se conecta con JOBS_DATABASE_URL (miembro de koinonos_jobs): es la única
 * conexión donde la base acepta el contexto SYSTEM. Nunca se usa para
 * atender solicitudes de usuarios.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { applyStagingEnv } from "@/lib/staging-env";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

const g = globalThis as unknown as { prismaJobs?: PrismaClient };

function jobsClient(): PrismaClient {
  applyStagingEnv();
  if (!g.prismaJobs) {
    const url = process.env.JOBS_DATABASE_URL;
    if (!url) throw new Error("JOBS_DATABASE_URL no está definida");
    g.prismaJobs = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }), log: ["error"] });
  }
  return g.prismaJobs;
}

/** Ejecuta `fn` en una transacción con contexto SYSTEM. */
export async function withSystemContext<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, timeoutMs = 60_000): Promise<T> {
  return jobsClient().$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '', true), set_config('app.role', 'SYSTEM', true), set_config('app.org_id', '', true)`;
      return fn(tx);
    },
    { timeout: timeoutMs },
  );
}
