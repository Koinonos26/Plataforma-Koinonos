/**
 * Conexión del endpoint QR. Usa SURVEY_DATABASE_URL: un usuario LOGIN miembro
 * de `koinonos_survey`, que solo puede ejecutar org_anonymous.survey_form() y
 * org_anonymous.submit_idok(). No lee tablas ni conoce usuarios.
 */
import pg from "pg";
import { applyStagingEnv } from "@/lib/staging-env";

const g = globalThis as unknown as { idokPool?: pg.Pool };

function pool(): pg.Pool {
  applyStagingEnv();
  if (!g.idokPool) {
    const connectionString = process.env.SURVEY_DATABASE_URL;
    if (!connectionString) throw new Error("SURVEY_DATABASE_URL no está definida (ver .env.example).");
    g.idokPool = new pg.Pool({ connectionString, max: 5 });
  }
  return g.idokPool;
}

export async function surveyQuery<T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T[]> {
  return (await pool().query<T>(sql, params)).rows;
}
