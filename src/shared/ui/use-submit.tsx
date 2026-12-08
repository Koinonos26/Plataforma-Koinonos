"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";

/** Envía un formulario a la API, muestra el resultado y refresca la página. */
export function useSubmit(path: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  async function submit(body: unknown, ok: (r: Record<string, unknown>) => string): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(path, { body });
      setMsg({ tone: "success", text: ok(r) });
      router.refresh();
      return r;
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
      return null;
    } finally {
      setBusy(false);
    }
  }
  const feedback = msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>;
  return { busy, submit, feedback };
}

export const area = "block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3";
