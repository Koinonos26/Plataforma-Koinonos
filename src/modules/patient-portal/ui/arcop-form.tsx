"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ChoiceGroup, Field } from "@/shared/ui/form";
import { arcopCopy, type ArcopKind } from "../domain/arcop";

export function ArcopForm({ patientId }: { patientId: string }) {
  const router = useRouter();
  const [kind, setKind] = useState<ArcopKind>();
  const [scope, setScope] = useState<"ADMINISTRATIVE" | "CLINICAL" | "COMMUNICATIONS">("ADMINISTRATIVE");
  const [detail, setDetail] = useState("");
  const [msg, setMsg] = useState<{ tone: "success" | "warning" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!kind) return setMsg({ tone: "danger", text: "Elige qué derecho quieres ejercer." });
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ status: string; responseNote: string | null }>("/api/arcop", {
        body: { patientId, request: { kind, detail: detail || undefined, scope } },
      });
      setMsg(r.status === "REJECTED_LEGAL_RETENTION"
        ? { tone: "warning", text: r.responseNote ?? "La ficha clínica está bajo custodia legal." }
        : { tone: "success", text: "Recibimos tu solicitud. Te responderemos dentro del plazo legal." });
      setDetail("");
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <ChoiceGroup name="kind" legend="¿Qué quieres solicitar?" value={kind} onChange={setKind}
        options={(Object.keys(arcopCopy) as ArcopKind[]).map((k) => ({ value: k, label: `${arcopCopy[k].title}: ${arcopCopy[k].text}` }))} />
      {kind === "CANCELLATION" && (
        <ChoiceGroup name="scope" legend="¿Qué datos quieres suprimir?" value={scope} onChange={setScope}
          options={[
            { value: "COMMUNICATIONS", label: "Mis datos de contacto para mensajes y recordatorios" },
            { value: "ADMINISTRATIVE", label: "Datos administrativos que ya no sean necesarios" },
            { value: "CLINICAL", label: "Mi ficha clínica" },
          ]} />
      )}
      <Field id="detail" label="Detalle (opcional)" hint={kind === "RECTIFICATION" ? "Indica qué dato está mal y cuál es el correcto." : undefined}>
        <textarea id="detail" rows={4} maxLength={2000} value={detail} onChange={(e) => setDetail(e.target.value)}
          className="block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3" />
      </Field>
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" block disabled={busy}>{busy ? "Enviando…" : "Enviar solicitud"}</Button>
    </form>
  );
}
