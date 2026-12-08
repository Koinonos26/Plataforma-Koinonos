/**
 * Cliente Prisma único por proceso.
 *
 * Se conecta con DATABASE_URL: un usuario LOGIN miembro de `koinonos_app`,
 * que NO es dueño de las tablas y NO tiene BYPASSRLS. Toda lectura o
 * escritura de datos protegidos debe pasar por `withRlsContext` (rls.ts).
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { applyStagingEnv } from "@/lib/staging-env";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient(): PrismaClient {
  applyStagingEnv();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL no está definida. Revise .env (ver .env.example).");
  }
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

function client(): PrismaClient {
  if (!globalForPrisma.prisma) globalForPrisma.prisma = createClient();
  return globalForPrisma.prisma;
}

/**
 * Se crea en el primer uso, no al importar: así `next build` puede analizar
 * las rutas sin conexión a la base.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const c = client();
    const value = Reflect.get(c, prop, c) as unknown;
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(c) : value;
  },
});
