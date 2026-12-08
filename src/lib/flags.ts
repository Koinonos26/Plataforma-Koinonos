/** Atajo para consultar un feature flag con el cargador de la base. */
import { isEnabled, prismaFlagLoader } from "@/config/feature-flags";
import type { FeatureFlagKey } from "@/config/koinonos.config";

export const flag = (key: FeatureFlagKey) => isEnabled(key, prismaFlagLoader);
