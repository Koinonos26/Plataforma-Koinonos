"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Button, type ButtonProps } from "@/shared/ui/button";

/**
 * Botón que llama a la API y refresca la página. Con `confirm`, pide una
 * segunda pulsación (sin cuadros de diálogo del navegador, accesible por teclado).
 */
export function ActionButton({
  path, body, label, confirm, variant = "primary", size = "sm", onDone, disabled,
}: {
  path: string;
  body?: unknown;
  label: string;
  confirm?: string;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  onDone?: (r: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [stage, setStage] = useState<"idle" | "confirm" | "busy">("idle");
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setStage("busy");
    setError(null);
    try {
      const r = await api(path, { body: body ?? {} });
      onDone?.(r);
      router.refresh();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setStage("idle");
    }
  }

  return (
    <span className="inline-flex flex-col gap-1">
      {stage === "confirm" ? (
        <span className="inline-flex flex-wrap items-center gap-2" role="group" aria-label={confirm}>
          <span className="text-sm font-semibold">{confirm}</span>
          <Button size={size} variant={variant === "danger" ? "danger" : "primary"} onClick={run}>Sí, confirmar</Button>
          <Button size={size} variant="ghost" onClick={() => setStage("idle")}>No</Button>
        </span>
      ) : (
        <Button size={size} variant={variant} disabled={disabled || stage === "busy"} onClick={() => (confirm ? setStage("confirm") : run())}>
          {stage === "busy" ? "Procesando…" : label}
        </Button>
      )}
      {error && <span role="alert" className="text-sm font-semibold text-light-red">{error}</span>}
    </span>
  );
}
