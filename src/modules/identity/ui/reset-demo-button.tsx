"use client";
import { useRef, useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Button } from "@/shared/ui/button";

/**
 * Restablece la sesión de demostración: cierra el perfil demo activo, vuelve a
 * la cuenta del presentador y recarga el catálogo. Pide confirmación antes.
 * No borra ni modifica registros de la base.
 */
export function ResetDemoButton({ viewingAs }: { viewingAs: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      if (viewingAs) await api("/api/demo/ver-como", { body: { cuenta: "propia" } });
      window.location.reload();
    } catch (e) {
      setError(messageFor(e));
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => dialog.current?.showModal()}>Restablecer datos demo</Button>
      <dialog
        ref={dialog}
        aria-labelledby="restablecer-titulo"
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-koinonos-border p-0 text-koinonos-primary shadow-xl backdrop:bg-koinonos-primary/40"
      >
        <div className="p-6">
          <h2 id="restablecer-titulo" className="font-display text-lg font-bold">¿Restablecer la demostración?</h2>
          <p className="mt-2 text-sm text-koinonos-ink-soft">
            Se cerrará el perfil de demostración activo y volverás a tu cuenta con el catálogo en su estado inicial.
          </p>
          {error && <p role="alert" className="mt-3 text-sm font-semibold text-light-red">{error}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => dialog.current?.close()} disabled={busy}>Cancelar</Button>
            <Button type="button" size="sm" variant="primary" onClick={confirm} disabled={busy}>{busy ? "Restableciendo…" : "Sí, restablecer"}</Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
