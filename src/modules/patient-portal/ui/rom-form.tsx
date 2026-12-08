"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ChoiceGroup } from "@/shared/ui/form";

export function RomForm({ id, items, options, backHref }: { id: string; items: readonly string[]; options: readonly { value: number; label: string }[]; backHref: string }) {
  const router = useRouter();
  const [answers, setAnswers] = useState<(number | undefined)[]>(Array(items.length).fill(undefined));
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (answers.some((a) => a === undefined)) return setError("Responde todas las preguntas.");
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ followUp: boolean }>(`/api/rom/${id}`, { body: { items: answers } });
      setDone(r.followUp);
      router.refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (done !== null) {
    return (
      <div className="space-y-4">
        <Alert tone="success" title="¡Gracias!">Tu terapeuta verá tus respuestas antes de la sesión.</Alert>
        {done && (
          <Alert tone="warning" title="Queremos acompañarte">
            Por tus respuestas, alguien del equipo te contactará pronto. Si sientes que estás en peligro, llama ahora al <a className="font-semibold underline" href="tel:*4141">*4141</a> o al <a className="font-semibold underline" href="tel:131">131</a>.
          </Alert>
        )}
        <a className="k-btn k-btn-primary" href={backHref}>Volver a Mi camino</a>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-7" noValidate>
      {items.map((text, i) => (
        <ChoiceGroup key={i} name={`i${i}`} legend={`${i + 1}. ${text}`} value={answers[i]} options={options}
          onChange={(v) => setAnswers((a) => a.map((x, j) => (j === i ? v : x)))} />
      ))}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      <Button type="submit" variant="cta" block size="lg" disabled={busy}>{busy ? "Enviando…" : "Enviar respuestas"}</Button>
    </form>
  );
}
