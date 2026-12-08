"use client";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ViewAsButton } from "./view-as-button";

/**
 * Modo presentación: crea una videollamada de prueba que empieza ahora entre
 * Ignacio Herrera (paciente de práctica) y la psicóloga demo.
 */
export function DemoVideoCard({ videoReady }: { videoReady: boolean }) {
  const [id, setId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-3 space-y-3 text-sm">
      {!videoReady && (
        <Alert tone="warning">
          Falta conectar el servidor de video (LiveKit). Puedes crear la cita, pero la sala dirá que el video no está disponible hasta que se configure.
        </Alert>
      )}
      {!id ? (
        <Button type="button" size="sm" variant="cta" disabled={busy} onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            setId((await api<{ id: string }>("/api/demo/videollamada", { body: {} })).id);
          } catch (e) {
            setError(messageFor(e));
          } finally {
            setBusy(false);
          }
        }}>
          {busy ? "Creando…" : "Crear videollamada de prueba (empieza ahora)"}
        </Button>
      ) : (
        <>
          <p>Lista: cita en línea de 45 minutos que empieza ahora. Para ver las dos caras de la llamada, abre cada lado en un dispositivo distinto (por ejemplo, computador y celular).</p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>En este dispositivo: <ViewAsButton cuenta="psicologa1" destino={`/sala/${id}`}>Entrar como psicóloga</ViewAsButton></li>
            <li>En el otro dispositivo: ingresa con tu cuenta, abre &quot;Modo presentación&quot;, vuelve a tocar &quot;Crear videollamada de prueba&quot; (abre la misma cita) y elige <ViewAsButton cuenta="caso-mejora" destino={`/sala/${id}`} variant="ghost">Entrar como Ignacio (paciente)</ViewAsButton></li>
          </ol>
        </>
      )}
      {error && <p role="alert" className="font-semibold text-light-red">{error}</p>}
    </div>
  );
}
