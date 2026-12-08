"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Select } from "@/shared/ui/form";
import { emptyContent, noteFormats, riskOptions, type NoteFormat } from "./note-fields";

const area = "block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3";

/**
 * Editor de evolución. Guarda borrador o firma. Una evolución firmada queda
 * inmutable (DS 41); las correcciones se hacen con adendas.
 */
export function NoteEditor({
  patientId, appointmentId, formats = ["SOAP", "STRUCTURED", "PSYCHOMETRIC_REPORT"], draft, compact, onSaved,
}: {
  patientId: string;
  appointmentId?: string | null;
  formats?: NoteFormat[];
  draft?: { id: string; format: NoteFormat; content: Record<string, unknown> };
  compact?: boolean;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [format, setFormat] = useState<NoteFormat>(draft?.format ?? formats[0]!);
  const [content, setContent] = useState<Record<string, unknown>>(draft?.content ?? emptyContent(draft?.format ?? formats[0]!));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const prefix = draft?.id ?? appointmentId ?? patientId;

  function changeFormat(f: NoteFormat) {
    setFormat(f);
    setContent(emptyContent(f));
  }

  async function save(sign: boolean) {
    setBusy(true);
    setMsg(null);
    const note = { format, content };
    try {
      if (draft) {
        await api(`/api/clinico/notas/${draft.id}`, { body: { action: "update", note } });
        if (sign) await api(`/api/clinico/notas/${draft.id}`, { body: { action: "sign" } });
      } else {
        await api(`/api/clinico/pacientes/${patientId}/notas`, { body: { note, appointmentId: appointmentId ?? null, sign } });
      }
      setMsg({ tone: "success", text: sign ? "Evolución firmada. Desde ahora solo admite adendas." : "Borrador guardado." });
      if (!draft) setContent(emptyContent(format));
      onSaved?.();
      router.refresh();
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(false); }} noValidate>
      {formats.length > 1 && !draft && (
        <Field id={`${prefix}-format`} label="Formato">
          <Select id={`${prefix}-format`} value={format} onChange={(e) => changeFormat(e.target.value as NoteFormat)}>
            {formats.map((f) => <option key={f} value={f}>{noteFormats[f].label}</option>)}
          </Select>
        </Field>
      )}
      {noteFormats[format].fields.map((f) => {
        const id = `${prefix}-${f.key}`;
        if (f.kind === "bool") {
          return <Check key={f.key} id={id} label={f.label} checked={!!content[f.key]} onChange={(v) => setContent({ ...content, [f.key]: v })} />;
        }
        if (f.kind === "risk") {
          return (
            <Field key={f.key} id={id} label={f.label}>
              <Select id={id} value={String(content[f.key] ?? "SIN_RIESGO")} onChange={(e) => setContent({ ...content, [f.key]: e.target.value })}>
                {riskOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </Field>
          );
        }
        return (
          <Field key={f.key} id={id} label={f.label} hint={compact ? undefined : f.hint}>
            {f.kind === "short" ? (
              <input id={id} className={area} maxLength={80} value={String(content[f.key] ?? "")} onChange={(e) => setContent({ ...content, [f.key]: e.target.value })} />
            ) : (
              <textarea id={id} className={area} rows={compact ? 2 : 4} maxLength={6000} value={String(content[f.key] ?? "")}
                onChange={(e) => setContent({ ...content, [f.key]: e.target.value })} />
            )}
          </Field>
        );
      })}
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="ghost" disabled={busy}>Guardar borrador</Button>
        <Button type="button" disabled={busy} onClick={() => void save(true)}>Firmar evolución</Button>
      </div>
    </form>
  );
}

export function AddendumForm({ noteId }: { noteId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await api(`/api/clinico/notas/${noteId}`, { body: { action: "addendum", addendum: { text } } });
          setText("");
          router.refresh();
        } catch (x) {
          setErr(messageFor(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field id={`add-${noteId}`} label="Adenda firmada" hint="Corrige o complementa la evolución. Queda con tu firma y la fecha.">
        <textarea id={`add-${noteId}`} className={area} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {err && <p role="alert" className="text-sm font-semibold text-light-red">{err}</p>}
      <Button size="sm" type="submit" disabled={busy || text.trim().length < 5}>Firmar adenda</Button>
    </form>
  );
}
