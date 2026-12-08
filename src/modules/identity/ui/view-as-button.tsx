"use client";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Button } from "@/shared/ui/button";

/** Cambia de perfil en el modo presentación y navega al inicio de ese perfil. */
export function ViewAsButton({ cuenta, destino, children, variant = "primary" }: { cuenta: string; destino?: string; children: React.ReactNode; variant?: "primary" | "ghost" | "cta" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <Button type="button" size="sm" variant={variant} disabled={busy} onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ next: string }>("/api/demo/ver-como", { body: { cuenta, destino } });
          window.location.assign(r.next);
        } catch (e) {
          setError(messageFor(e));
          setBusy(false);
        }
      }}>
        {busy ? "Entrando…" : children}
      </Button>
      {error && <span role="alert" className="text-sm font-semibold text-light-red">{error}</span>}
    </span>
  );
}
