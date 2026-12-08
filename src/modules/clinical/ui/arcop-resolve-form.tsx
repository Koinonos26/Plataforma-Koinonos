"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Select } from "@/shared/ui/form";

const defaults: Record<string, string> = {
  ACCESS: "Adjuntamos una copia de su ficha clínica en formato HL7 FHIR. Puede descargarla desde su portal.",
  PORTABILITY: "Adjuntamos sus datos en formato HL7 FHIR para entregarlos a otro prestador. Puede descargarlos desde su portal.",
  RECTIFICATION: "Corregimos el dato indicado en su ficha administrativa.",
  OPPOSITION: "Dejamos de enviarle los mensajes indicados.",
  CANCELLATION: "Eliminamos los datos administrativos que ya no son necesarios. La ficha clínica se conserva por custodia legal.",
};

export function ArcopResolveForm({ id, kind }: { id: string; kind: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<"FULFILLED" | "PARTIALLY_FULFILLED" | "IN_REVIEW">("FULFILLED");
  const [note, setNote] = useState(defaults[kind] ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const withExport = (kind === "ACCESS" || kind === "PORTABILITY") && status !== "IN_REVIEW";
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setMsg(null);
      try {
        await api(`/api/clinico/arcop/${id}`, { body: { status, responseNote: note } });
        setMsg({ tone: "success", text: withExport ? "Respondida. La copia FHIR quedó cifrada y disponible para el titular." : "Respuesta registrada." });
        router.refresh();
      } catch (err) {
        setMsg({ tone: "danger", text: messageFor(err) });
      } finally {
        setBusy(false);
      }
    }}>
      <Field id={`st-${id}`} label="Estado">
        <Select id={`st-${id}`} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="FULFILLED">Respondida</option>
          <option value="PARTIALLY_FULFILLED">Respondida en parte</option>
          <option value="IN_REVIEW">En revisión</option>
        </Select>
      </Field>
      <Field id={`nt-${id}`} label="Respuesta al titular (la verá en su portal)">
        <textarea id={`nt-${id}`} rows={3} maxLength={2000} className="block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {withExport && <p className="text-sm">Se generará la copia de la ficha (HL7 FHIR R4, Core-CL) con las evoluciones firmadas.</p>}
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" size="sm" disabled={busy || note.trim().length < 5}>{busy ? "Procesando…" : "Guardar respuesta"}</Button>
    </form>
  );
}
