/** Procesos programados de facturación electrónica (contexto SYSTEM). */
import { runCafAlert, runDteDispatch, runF29Drafts } from "./dte-service";

export const billingJobs = {
  /** Cada 5 min: emite lo que está en cola y reintenta la contingencia. */
  "dte-dispatch": () => runDteDispatch(),
  /** Diario 08:00 Chile: folios CAF bajo el 15 %. */
  "caf-alert": () => runCafAlert(),
  /** Diario 07:00 Chile: borrador F29 del mes anterior (hasta el día 20). */
  "f29-draft": () => runF29Drafts(),
} as const;
