"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Button } from "@/shared/ui/button";

/** Revocar requiere confirmación explícita (dos pasos, sin diálogos del navegador). */
export function RevokeConsentButton({ consentId }: { consentId: string }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!confirm) return <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>Revocar</Button>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-sm">Sin consentimiento no podremos atenderte. ¿Confirmas?</span>
      <Button variant="danger" size="sm" onClick={async () => {
        try { await api("/api/consent/revoke", { body: { consentId } }); router.refresh(); } catch (e) { setError(messageFor(e)); }
      }}>Sí, revocar</Button>
      <Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>Cancelar</Button>
      {error && <span role="alert" className="text-sm text-light-red">{error}</span>}
    </span>
  );
}
