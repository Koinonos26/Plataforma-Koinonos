/**
 * Derivación de secretos del ENTORNO DE PRUEBAS a partir de un único secreto
 * (KOINONOS_STAGING_SECRET). Evita copiar a mano una decena de claves en el
 * panel del proveedor. Solo se usa con APP_ENV=staging: en producción cada
 * secreto se genera y se guarda por separado (docs/DESPLIEGUE.md).
 *
 * La misma lógica está en src/lib/staging-env.ts (la usa la aplicación);
 * tests/unit/despliegue.test.ts verifica que ambas den lo mismo.
 */
import { createHmac } from "node:crypto";

export const DB_ROLES = { web: "koinonos_web", cron: "koinonos_cron", qr: "koinonos_qr" };

/** 32 bytes derivados para una etiqueta. */
export function derive(secret, label) {
  return createHmac("sha256", secret).update(`koinonos-staging:${label}`).digest();
}

export const dbPassword = (secret, role) => derive(secret, `db:${role}`).toString("base64url");

/** Cambia usuario y clave de una URL de Supabase (directa o pooler "usuario.ref"). */
export function withDbUser(url, role, password) {
  const u = new URL(url);
  const user = decodeURIComponent(u.username);
  const dot = user.indexOf(".");
  u.username = dot > 0 ? `${role}${user.slice(dot)}` : role;
  u.password = password;
  // SSL obligatorio salvo sslmode explícito; sin verificar la cadena (aceptable solo en pruebas).
  if (!u.searchParams.has("sslmode")) u.searchParams.set("sslmode", "require");
  u.searchParams.set("uselibpqcompat", "true");
  return u.toString();
}

export function minSecretOk(secret) {
  return typeof secret === "string" && secret.length >= 32;
}
