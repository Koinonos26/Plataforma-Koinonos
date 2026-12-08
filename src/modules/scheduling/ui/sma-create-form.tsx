"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";

export function SmaCreateForm() {
  const router = useRouter();
  const [when, setWhen] = useState("");
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (!when) return setMsg({ tone: "danger", text: "Elige fecha y hora." });
      setBusy(true);
      setMsg(null);
      try {
        await api("/api/clinico/sma", { body: { startsAt: new Date(when).toISOString(), topic } });
        setMsg({ tone: "success", text: "SMA publicada. Los pacientes con plan MEV ya pueden inscribirse." });
        setTopic("");
        router.refresh();
      } catch (err) {
        setMsg({ tone: "danger", text: messageFor(err) });
      } finally {
        setBusy(false);
      }
    }}>
      <Field id="sma-when" label="Fecha y hora de inicio"><Input id="sma-when" type="datetime-local" step={1800} value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      <Field id="sma-topic" label="Tema" hint="Ej.: Sueño reparador, alimentación basada en plantas, movimiento diario.">
        <Input id="sma-topic" maxLength={120} value={topic} onChange={(e) => setTopic(e.target.value)} />
      </Field>
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" disabled={busy || topic.trim().length < 3}>Publicar SMA (60 min, 6 a 8 pacientes)</Button>
    </form>
  );
}
