/**
 * Resolución de feature flags: valor por defecto del config, sobrescrito por
 * platform.system_feature_flags. Caché en memoria de 30 segundos para no
 * consultar la base en cada solicitud.
 */
import { featureFlagDefaults, type FeatureFlagKey } from "./koinonos.config";

export type FlagOverrides = Partial<Record<FeatureFlagKey, boolean>>;
export type FlagLoader = () => Promise<{ key: string; enabled: boolean }[]>;

const TTL_MS = 30_000;
let cache: { at: number; values: Record<FeatureFlagKey, boolean> } | null = null;

function isKnownFlag(key: string): key is FeatureFlagKey {
  return Object.hasOwn(featureFlagDefaults, key);
}

/** Combina valores por defecto con las filas de la base. Las llaves desconocidas se ignoran. */
export function mergeFlags(rows: { key: string; enabled: boolean }[]): Record<FeatureFlagKey, boolean> {
  const out = { ...featureFlagDefaults } as Record<FeatureFlagKey, boolean>;
  for (const r of rows) {
    if (isKnownFlag(r.key)) out[r.key] = r.enabled;
  }
  return out;
}

export async function getFlags(load: FlagLoader, now = Date.now()): Promise<Record<FeatureFlagKey, boolean>> {
  if (cache && now - cache.at < TTL_MS) return cache.values;
  const values = mergeFlags(await load());
  cache = { at: now, values };
  return values;
}

export async function isEnabled(key: FeatureFlagKey, load: FlagLoader): Promise<boolean> {
  return (await getFlags(load))[key];
}

/** Para pruebas y después de que SUPER_ADMIN cambia un flag. */
export function invalidateFlagCache(): void {
  cache = null;
}

/** Cargador por defecto con Prisma (la tabla es legible por cualquier rol). */
export const prismaFlagLoader: FlagLoader = async () => {
  const { prisma } = await import("@/lib/db/prisma");
  return prisma.systemFeatureFlag.findMany({ select: { key: true, enabled: true } });
};
