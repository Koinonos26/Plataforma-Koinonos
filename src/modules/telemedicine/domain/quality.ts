/**
 * Calidad de la videoconsulta: prueba pre-sala y respaldo automático a solo audio.
 * Lógica pura, compartida por el navegador y las pruebas.
 */
import { z } from "zod";
import { telemedicine } from "@/config/koinonos.config";

export interface PreflightResult {
  cameraOk: boolean;
  microphoneOk: boolean;
  downKbps: number | null;
  rttMs: number | null;
  privateEnvironment: boolean;
}

export type PreflightVerdict = "VIDEO" | "AUDIO_ONLY" | "BLOCKED";

export interface PreflightReport {
  verdict: PreflightVerdict;
  reasons: string[];
}

/**
 * VIDEO: todo en orden. AUDIO_ONLY: se puede atender, pero la red o la cámara
 * no permiten video estable (zonas rurales). BLOCKED: sin micrófono, sin red
 * suficiente o sin un lugar privado, no se entra a la sala.
 */
export function preflightVerdict(r: PreflightResult): PreflightReport {
  const p = telemedicine.preflight;
  const reasons: string[] = [];
  if (!r.microphoneOk) reasons.push("No detectamos tu micrófono. Revisa los permisos del navegador.");
  if (!r.privateEnvironment) reasons.push("Confirma que estás en un lugar privado, donde nadie más escuche la conversación.");
  if (r.downKbps !== null && r.downKbps < p.minAudioDownKbps) reasons.push("Tu conexión es demasiado lenta incluso para audio.");
  if (reasons.length) return { verdict: "BLOCKED", reasons };

  if (!r.cameraOk) reasons.push("No detectamos tu cámara: la atención será solo con audio.");
  if (r.downKbps !== null && r.downKbps < p.minVideoDownKbps) reasons.push("Tu conexión es lenta: usaremos solo audio para que no se corte.");
  if (r.rttMs !== null && r.rttMs > p.maxRttMs) reasons.push("La conexión tiene mucho retardo: usaremos solo audio.");
  return { verdict: reasons.length ? "AUDIO_ONLY" : "VIDEO", reasons };
}

export interface QualitySample { packetLossPct: number | null; bitrateKbps: number | null; rttMs: number | null }

export function isBadSample(s: QualitySample): boolean {
  const f = telemedicine.audioFallback;
  return (
    (s.packetLossPct !== null && s.packetLossPct > f.maxPacketLossPct) ||
    (s.rttMs !== null && s.rttMs > f.maxRttMs) ||
    (s.bitrateKbps !== null && s.bitrateKbps > 0 && s.bitrateKbps < f.minBitrateKbps)
  );
}

/**
 * Máquina de estados del respaldo a audio: tras N muestras malas seguidas
 * apaga el video. No lo vuelve a encender solo, para no oscilar; la persona
 * puede reactivarlo con un botón.
 */
export class AudioFallbackMonitor {
  private bad = 0;
  audioOnly = false;
  constructor(private readonly threshold = telemedicine.audioFallback.consecutiveBadSamples) {}

  /** Devuelve true en la muestra que dispara el cambio a solo audio. */
  push(s: QualitySample): boolean {
    if (this.audioOnly) return false;
    this.bad = isBadSample(s) ? this.bad + 1 : 0;
    if (this.bad >= this.threshold) {
      this.audioOnly = true;
      return true;
    }
    return false;
  }

  reset(): void {
    this.bad = 0;
    this.audioOnly = false;
  }
}

/** ¿Está abierta la sala para esta cita? */
export function joinWindow(startsAt: Date, endsAt: Date, now: Date): "TOO_EARLY" | "OPEN" | "CLOSED" {
  const opens = startsAt.getTime() - telemedicine.joinOpensMinutesBefore * 60_000;
  const closes = endsAt.getTime() + telemedicine.joinClosesMinutesAfter * 60_000;
  if (now.getTime() < opens) return "TOO_EARLY";
  return now.getTime() > closes ? "CLOSED" : "OPEN";
}

export const TelemetryInput = z.object({
  preflightOk: z.boolean().optional(),
  bitrateKbps: z.number().int().min(0).max(100_000).nullable().optional(),
  packetLossPct: z.number().min(0).max(100).nullable().optional(),
  rttMs: z.number().int().min(0).max(60_000).nullable().optional(),
  audioOnly: z.boolean().default(false),
});
export type TelemetryInput = z.infer<typeof TelemetryInput>;
