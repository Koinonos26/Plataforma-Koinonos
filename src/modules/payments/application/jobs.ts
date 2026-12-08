/** Procesos programados de pagos (contexto SYSTEM). */
import { runPatCharges } from "./payment-service";

export const paymentJobs = {
  /** Cuotas PAT vencidas y reintentos d+1/d+3/d+7 (cada hora; los reintentos vencen a las 10:00 Chile). */
  "pat-charge": () => runPatCharges(),
} as const;
