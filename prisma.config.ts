/**
 * Configuración de Prisma 7.
 * - DATABASE_URL: usuario de la aplicación (sin BYPASSRLS, no dueño de tablas).
 * - MIGRATION_DATABASE_URL: usuario dueño del esquema, solo para migraciones.
 */
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: env("MIGRATION_DATABASE_URL") },
});
