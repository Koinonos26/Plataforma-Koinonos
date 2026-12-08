/**
 * Entorno del despliegue, distinto de NODE_ENV.
 *
 * `next build` y `next start` fijan NODE_ENV=production también en el entorno
 * de pruebas. APP_ENV dice si el despliegue atiende personas reales:
 *   - production: se prohíben pasarelas, proveedores y mensajeros simulados.
 *   - staging: igual que producción, pero permite simuladores (datos ficticios).
 *   - development: local.
 * Si APP_ENV no está definida, se asume production cuando NODE_ENV lo es
 * (falla cerrada: un despliegue sin configurar nunca usa simuladores).
 */
export type AppEnv = "development" | "staging" | "production";

export function appEnv(env: Record<string, string | undefined> = process.env): AppEnv {
  const v = env.APP_ENV;
  if (v === "development" || v === "staging" || v === "production") return v;
  return env.NODE_ENV === "production" ? "production" : "development";
}

/** true solo en el despliegue que atiende personas reales. */
export function isRealProduction(env: Record<string, string | undefined> = process.env): boolean {
  return appEnv(env) === "production";
}
