"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";

const kinds = [
  { value: "EXPLORATORY", label: "Sesión exploratoria" },
  { value: "PSYCHOTHERAPY", label: "Psicoterapia" },
  { value: "COUPLE_THERAPY", label: "Terapia de pareja" },
  { value: "PSYCHOMETRY", label: "Evaluación psicométrica" },
  { value: "PSYCHIATRY", label: "Psiquiatría" },
  { value: "PSYCHIATRY_IJ", label: "Psiquiatría infanto-juvenil" },
  { value: "MEV_INDIVIDUAL", label: "Medicina del estilo de vida" },
] as const;

/** Hora local de Chile (datetime-local) → ISO con desfase, calculado por el navegador. */
const toIso = (local: string) => new Date(local).toISOString();

export function AvailabilityForm() {
  const router = useRouter();
  const [date, setDate] = useState("");
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("13:00");
  const [modality, setModality] = useState<"ONLINE" | "FLEX_BOX_SANTIAGO" | "ON_SITE">("ONLINE");
  const [selected, setSelected] = useState<string[]>(["PSYCHOTHERAPY"]);
  const [isPublic, setIsPublic] = useState(true);
  const [weeks, setWeeks] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!date || selected.length === 0) return setMsg({ tone: "danger", text: "Elige la fecha y al menos un tipo de atención." });
    setBusy(true);
    setMsg(null);
    try {
      const block = { startsAt: toIso(`${date}T${from}`), endsAt: toIso(`${date}T${to}`), modality, serviceKinds: selected, isPublic };
      const r = await api<{ created?: number; skipped?: string[] }>("/api/clinico/disponibilidad", { body: { block, weeks } });
      if (r.skipped?.length) setMsg({ tone: "warning", text: `Se crearon ${r.created} bloques. ${r.skipped.length} chocaban con bloques existentes y no se crearon.` });
      else setMsg({ tone: "success", text: weeks > 1 ? `Se crearon ${r.created} bloques semanales.` : "Bloque publicado." });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="av-date" label="Fecha"><Input id="av-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field id="av-from" label="Desde"><Input id="av-from" type="time" step={1800} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="av-to" label="Hasta"><Input id="av-to" type="time" step={1800} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <Field id="av-mod" label="Modalidad">
        <Select id="av-mod" value={modality} onChange={(e) => setModality(e.target.value as typeof modality)}>
          <option value="ONLINE">En línea (videoconsulta)</option>
          <option value="FLEX_BOX_SANTIAGO">Flex-Box Santiago</option>
          <option value="ON_SITE">Presencial</option>
        </Select>
      </Field>
      <fieldset>
        <legend className="font-semibold">Atenciones que ofreces en este bloque</legend>
        {kinds.map((k) => (
          <Check key={k.value} id={`av-k-${k.value}`} label={k.label} checked={selected.includes(k.value)}
            onChange={(v) => setSelected(v ? [...selected, k.value] : selected.filter((x) => x !== k.value))} />
        ))}
      </fieldset>
      <Check id="av-public" label="Visible para reserva de pacientes (desmarca para cupos ring-fenced o de uso interno)" checked={isPublic} onChange={setIsPublic} />
      <Field id="av-weeks" label="Repetir cada semana" hint="1 = solo esta fecha. Máximo 12 semanas.">
        <Input id="av-weeks" type="number" min={1} max={12} value={weeks} onChange={(e) => setWeeks(Math.min(12, Math.max(1, Number(e.target.value) || 1)))} />
      </Field>
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" disabled={busy}>{busy ? "Publicando…" : "Publicar disponibilidad"}</Button>
    </form>
  );
}
