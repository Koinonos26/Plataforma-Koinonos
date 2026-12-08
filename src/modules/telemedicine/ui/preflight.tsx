"use client";
import { useEffect, useRef, useState } from "react";
import { telemedicine } from "@/config/koinonos.config";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check } from "@/shared/ui/form";
import { preflightVerdict, type PreflightReport, type PreflightResult } from "../domain/quality";

export interface PreflightOutcome {
  report: PreflightReport;
  result: PreflightResult;
}

/** Mide bajada y latencia con la carga de prueba del servidor (bytes aleatorios, sin caché). */
async function measureNetwork(): Promise<{ downKbps: number | null; rttMs: number | null }> {
  try {
    const t0 = performance.now();
    const res = await fetch(`/api/video/preflight?t=${Date.now()}`, { cache: "no-store", credentials: "same-origin" });
    const t1 = performance.now();
    const buf = await res.arrayBuffer();
    const t2 = performance.now();
    if (!res.ok) return { downKbps: null, rttMs: null };
    const seconds = Math.max((t2 - t0) / 1000, 0.001);
    return { downKbps: Math.round((buf.byteLength * 8) / 1000 / seconds), rttMs: Math.round(t1 - t0) };
  } catch {
    return { downKbps: null, rttMs: null };
  }
}

/**
 * Prueba pre-sala: cámara, micrófono, ancho de banda, latencia y lugar
 * privado. El resultado decide si se entra con video, solo audio o no se entra.
 */
export function Preflight({ onReady }: { onReady: (o: PreflightOutcome) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<"idle" | "testing" | "done">("idle");
  const [camera, setCamera] = useState<boolean | null>(null);
  const [mic, setMic] = useState<boolean | null>(null);
  const [level, setLevel] = useState(0);
  const [net, setNet] = useState<{ downKbps: number | null; rttMs: number | null } | null>(null);
  const [privateEnv, setPrivateEnv] = useState(false);

  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  async function run() {
    setStatus("testing");
    let cam = false;
    let mc = false;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } });
      streamRef.current = s;
      cam = s.getVideoTracks().length > 0;
      mc = s.getAudioTracks().length > 0;
      if (videoRef.current) videoRef.current.srcObject = s;
    } catch {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = s;
        mc = true;
      } catch {
        mc = false;
      }
    }
    setCamera(cam);
    setMic(mc);
    if (mc && streamRef.current) {
      // Medidor de nivel del micrófono durante 3 segundos.
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(streamRef.current);
      const an = ctx.createAnalyser();
      src.connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      const started = performance.now();
      const tick = () => {
        an.getByteFrequencyData(data);
        setLevel(Math.min(100, Math.round((data.reduce((a, b) => a + b, 0) / data.length) * 1.5)));
        if (performance.now() - started < 3000) requestAnimationFrame(tick);
        else void ctx.close();
      };
      tick();
    }
    setNet(await measureNetwork());
    setStatus("done");
  }

  const result: PreflightResult | null = status === "done"
    ? { cameraOk: !!camera, microphoneOk: !!mic, downKbps: net?.downKbps ?? null, rttMs: net?.rttMs ?? null, privateEnvironment: privateEnv }
    : null;
  const report = result ? preflightVerdict(result) : null;

  return (
    <section aria-labelledby="pf-title" className="space-y-4">
      <h2 id="pf-title" className="font-display text-xl font-bold">Antes de entrar</h2>
      <p>Revisamos tu cámara, micrófono y conexión. La sesión no se graba y viaja cifrada de extremo a extremo.</p>
      <div className="grid gap-4 md:grid-cols-2">
        <video ref={videoRef} autoPlay muted playsInline className="aspect-video w-full rounded-[0.625rem] bg-koinonos-primary" aria-label="Vista previa de tu cámara" />
        <ul className="space-y-2">
          <li>Cámara: <strong>{camera === null ? "sin probar" : camera ? "funciona" : "no disponible"}</strong></li>
          <li>
            Micrófono: <strong>{mic === null ? "sin probar" : mic ? "funciona" : "no disponible"}</strong>
            {mic && (
              <span className="mt-1 block h-2 w-full overflow-hidden rounded bg-koinonos-border" role="meter" aria-label="Nivel del micrófono" aria-valuenow={level} aria-valuemin={0} aria-valuemax={100}>
                <span className="block h-2 bg-koinonos-secondary" style={{ width: `${level}%` }} />
              </span>
            )}
          </li>
          <li>Conexión: <strong>{net ? (net.downKbps !== null ? `${net.downKbps.toLocaleString("es-CL")} kbps, ${net.rttMs} ms` : "no se pudo medir") : "sin probar"}</strong></li>
          <li className="text-sm">Video estable desde {telemedicine.preflight.minVideoDownKbps} kbps. Con menos, la atención será solo con audio.</li>
        </ul>
      </div>
      <Check id="pf-private" label="Estoy en un lugar privado, donde nadie más escucha la conversación." checked={privateEnv} onChange={setPrivateEnv} />
      {status !== "done" ? (
        <Button onClick={run} disabled={status === "testing"}>{status === "testing" ? "Probando…" : "Probar cámara, micrófono y conexión"}</Button>
      ) : report && (
        <div className="space-y-3">
          {report.verdict === "VIDEO" && <Alert tone="success" title="Todo listo para la videoconsulta." />}
          {report.verdict === "AUDIO_ONLY" && <Alert tone="warning" title="Entrarás solo con audio"><ul className="list-disc pl-5">{report.reasons.map((r) => <li key={r}>{r}</li>)}</ul></Alert>}
          {report.verdict === "BLOCKED" && <Alert tone="danger" live="assertive" title="Aún no puedes entrar"><ul className="list-disc pl-5">{report.reasons.map((r) => <li key={r}>{r}</li>)}</ul></Alert>}
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={run}>Repetir prueba</Button>
            <Button
              disabled={report.verdict === "BLOCKED"}
              onClick={() => {
                streamRef.current?.getTracks().forEach((t) => t.stop());
                onReady({ report, result: result! });
              }}
            >
              Entrar a la sala
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
