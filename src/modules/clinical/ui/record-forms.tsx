"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import { searchIcd10 } from "../domain/diagnoses";

const area = "block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3";

function useSubmit(path: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  async function submit(body: unknown, ok: (r: Record<string, unknown>) => string): Promise<boolean> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(path, { body });
      setMsg({ tone: "success", text: ok(r) });
      router.refresh();
      return true;
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }
  const feedback = msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>;
  return { busy, submit, feedback };
}

/* -------------------------------------------------------------------------- */

export function DiagnosisForm({ patientId }: { patientId: string }) {
  const [system, setSystem] = useState<"ICD10" | "DSM5TR">("ICD10");
  const [q, setQ] = useState("");
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [primary, setPrimary] = useState(false);
  const hits = useMemo(() => (q.trim().length >= 2 ? searchIcd10(q) : []), [q]);
  const { busy, submit, feedback } = useSubmit(`/api/clinico/pacientes/${patientId}/diagnosticos`);

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await submit({ system, code, label, isPrimary: primary }, () => "Diagnóstico registrado.")) {
          setQ(""); setCode(""); setLabel(""); setPrimary(false);
        }
      }}
    >
      <Field id="dx-system" label="Sistema">
        <Select id="dx-system" value={system} onChange={(e) => setSystem(e.target.value as "ICD10" | "DSM5TR")}>
          <option value="ICD10">CIE-10 (OMS)</option>
          <option value="DSM5TR">DSM-5-TR (códigos CIE-10-MC)</option>
        </Select>
      </Field>
      <Field id="dx-q" label="Buscar" hint="Escribe un código (F32) o palabras (depresivo).">
        <Input id="dx-q" value={q} onChange={(e) => setQ(e.target.value)} aria-controls="dx-results" autoComplete="off" />
      </Field>
      {hits.length > 0 && (
        <ul id="dx-results" className="max-h-48 overflow-auto rounded-[0.625rem] border border-koinonos-border bg-white">
          {hits.map((h) => (
            <li key={h.code}>
              <button type="button" className="block w-full px-3 py-2 text-left hover:bg-koinonos-bg focus:bg-koinonos-bg"
                onClick={() => { setCode(h.code); setLabel(h.label); setQ(""); }}>
                <span className="font-semibold">{h.code}</span> {h.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <Field id="dx-code" label="Código"><Input id="dx-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="F32.1" /></Field>
        <Field id="dx-label" label="Descripción"><Input id="dx-label" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      </div>
      <Check id="dx-primary" label="Diagnóstico principal" checked={primary} onChange={setPrimary} />
      {feedback}
      <Button type="submit" size="sm" disabled={busy || !code || label.length < 3}>Registrar diagnóstico</Button>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

interface Item { drug: string; presentation: string; dose: string; frequency: string; durationDays: number; quantity: string; instructions: string }
const emptyItem = (): Item => ({ drug: "", presentation: "", dose: "", frequency: "", durationDays: 30, quantity: "", instructions: "" });

export function PrescriptionForm({ patientId, maxItems }: { patientId: string; maxItems: number }) {
  const [kind, setKind] = useState<"SIMPLE" | "RETAINED" | "CHEQUE">("SIMPLE");
  // Simple: 30, 60, 90 o 180 días, o tratamiento permanente. Retenida y cheque: 30 días fijos.
  const [validity, setValidity] = useState<"30" | "60" | "90" | "180" | "PERMANENT">("30");
  const [items, setItems] = useState<Item[]>([emptyItem()]);
  const { busy, submit, feedback } = useSubmit(`/api/clinico/pacientes/${patientId}/recetas`);
  const set = (i: number, k: keyof Item, v: string | number) => setItems(items.map((it, j) => (j === i ? { ...it, [k]: v } : it)));

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const validityFields = kind !== "SIMPLE" ? {} : validity === "PERMANENT" ? { permanent: true } : { validDays: Number(validity) };
        const payload = { kind, ...validityFields, items: items.map((i) => ({ ...i, instructions: i.instructions || undefined })) };
        const ok = await submit(payload, (r) => {
          const signing = r.signing as { redirectUrl?: string | null } | null | undefined;
          const base = `Receta emitida. Código de verificación: ${String(r.verificationCode)}.`;
          if (kind === "SIMPLE") return base;
          return `${base} Queda pendiente de firma electrónica avanzada${signing?.redirectUrl ? ": completa la firma en la ventana del proveedor." : "; recibirás la solicitud de firma de tu proveedor."}`;
        });
        if (ok) setItems([emptyItem()]);
      }}
    >
      <Field id="rx-kind" label="Tipo de receta" hint="Retenida: psicotrópicos (DS 405). Cheque: estupefacientes (DS 404). Ambas requieren firma electrónica avanzada.">
        <Select id="rx-kind" value={kind} onChange={(e) => setKind(e.target.value as "SIMPLE" | "RETAINED" | "CHEQUE")}>
          <option value="SIMPLE">Receta simple</option>
          <option value="RETAINED">Receta retenida</option>
          <option value="CHEQUE">Receta cheque</option>
        </Select>
      </Field>
      {kind === "SIMPLE" ? (
        <Field id="rx-validity" label="Vigencia" hint="30 días por defecto.">
          <Select id="rx-validity" value={validity} onChange={(e) => setValidity(e.target.value as typeof validity)}>
            <option value="30">30 días</option>
            <option value="60">60 días</option>
            <option value="90">90 días</option>
            <option value="180">180 días</option>
            <option value="PERMANENT">Tratamiento permanente</option>
          </Select>
        </Field>
      ) : (
        <p className="text-sm">Vigencia fija de 30 días. El paciente recibe un aviso el día 25.</p>
      )}
      {items.map((it, i) => (
        <fieldset key={i} className="space-y-3 rounded-[0.625rem] border border-koinonos-border p-3">
          <legend className="px-1 font-semibold">Medicamento {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`rx-${i}-drug`} label="Principio activo"><Input id={`rx-${i}-drug`} value={it.drug} onChange={(e) => set(i, "drug", e.target.value)} /></Field>
            <Field id={`rx-${i}-pres`} label="Presentación"><Input id={`rx-${i}-pres`} value={it.presentation} onChange={(e) => set(i, "presentation", e.target.value)} placeholder="Comprimido 50 mg" /></Field>
            <Field id={`rx-${i}-dose`} label="Dosis"><Input id={`rx-${i}-dose`} value={it.dose} onChange={(e) => set(i, "dose", e.target.value)} placeholder="1 comprimido" /></Field>
            <Field id={`rx-${i}-freq`} label="Frecuencia"><Input id={`rx-${i}-freq`} value={it.frequency} onChange={(e) => set(i, "frequency", e.target.value)} placeholder="cada 24 horas" /></Field>
            <Field id={`rx-${i}-days`} label="Duración (días)"><Input id={`rx-${i}-days`} type="number" min={1} max={180} value={it.durationDays} onChange={(e) => set(i, "durationDays", Number(e.target.value))} /></Field>
            <Field id={`rx-${i}-qty`} label="Cantidad total"><Input id={`rx-${i}-qty`} value={it.quantity} onChange={(e) => set(i, "quantity", e.target.value)} placeholder="30 comprimidos" /></Field>
          </div>
          <Field id={`rx-${i}-ins`} label="Indicaciones (opcional)"><Input id={`rx-${i}-ins`} value={it.instructions} onChange={(e) => set(i, "instructions", e.target.value)} /></Field>
          {items.length > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>Quitar</Button>}
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        {items.length < maxItems && <Button type="button" size="sm" variant="ghost" onClick={() => setItems([...items, emptyItem()])}>Agregar medicamento</Button>}
        <Button type="submit" size="sm" disabled={busy}>Emitir receta</Button>
      </div>
      {feedback}
    </form>
  );
}

/* -------------------------------------------------------------------------- */

const certificateLabels: Record<string, string> = {
  ASISTENCIA: "Certificado de asistencia",
  REPOSO_INFORMATIVO: "Informe de reposo (no reemplaza la licencia médica electrónica)",
  INFORME_TRATAMIENTO: "Informe de tratamiento",
};

export function CertificateForm({ patientId, kinds }: { patientId: string; kinds: readonly string[] }) {
  const [kind, setKind] = useState(kinds[0]!);
  const [body, setBody] = useState("");
  const { busy, submit, feedback } = useSubmit(`/api/clinico/pacientes/${patientId}/certificados`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ kind, body }, (r) => `Documento emitido. Código: ${String(r.verificationCode)}`)) setBody("");
    }}>
      <Field id="cert-kind" label="Tipo">
        <Select id="cert-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k} value={k}>{certificateLabels[k] ?? k}</option>)}
        </Select>
      </Field>
      <Field id="cert-body" label="Texto" hint="Incluye solo la información necesaria para el fin del documento.">
        <textarea id="cert-body" className={area} rows={5} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" size="sm" disabled={busy || body.trim().length < 10}>Emitir documento</Button>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

export function PsychometricForm({ patientId, instruments }: { patientId: string; instruments: readonly string[] }) {
  const [instrument, setInstrument] = useState(instruments[0]!);
  const [other, setOther] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [scores, setScores] = useState([{ scale: "", value: "" }]);
  const [interpretation, setInterpretation] = useState("");
  const { busy, submit, feedback } = useSubmit(`/api/clinico/pacientes/${patientId}/psicometria`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const ok = await submit(
        { instrument, instrumentOther: instrument === "OTRO" ? other : undefined, administeredAt: date, scores: scores.filter((s) => s.scale && s.value), interpretation },
        () => "Resultados registrados.",
      );
      if (ok) { setScores([{ scale: "", value: "" }]); setInterpretation(""); }
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="psy-inst" label="Instrumento">
          <Select id="psy-inst" value={instrument} onChange={(e) => setInstrument(e.target.value)}>
            {instruments.map((i) => <option key={i} value={i}>{i === "OTRO" ? "Otro" : i}</option>)}
          </Select>
        </Field>
        <Field id="psy-date" label="Fecha de aplicación"><Input id="psy-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      {instrument === "OTRO" && <Field id="psy-other" label="Nombre del instrumento"><Input id="psy-other" value={other} onChange={(e) => setOther(e.target.value)} /></Field>}
      <fieldset className="space-y-2">
        <legend className="font-semibold">Puntajes por escala o índice</legend>
        {scores.map((s, i) => (
          <div key={i} className="grid grid-cols-[1fr_8rem] gap-2">
            <Input aria-label={`Escala ${i + 1}`} placeholder="Escala (ej.: ICV)" value={s.scale} onChange={(e) => setScores(scores.map((x, j) => (j === i ? { ...x, scale: e.target.value } : x)))} />
            <Input aria-label={`Puntaje ${i + 1}`} placeholder="Puntaje" value={s.value} onChange={(e) => setScores(scores.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          </div>
        ))}
        <Button type="button" size="sm" variant="ghost" onClick={() => setScores([...scores, { scale: "", value: "" }])}>Agregar escala</Button>
      </fieldset>
      <Field id="psy-int" label="Interpretación">
        <textarea id="psy-int" className={area} rows={4} maxLength={4000} value={interpretation} onChange={(e) => setInterpretation(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" size="sm" disabled={busy}>Registrar resultados</Button>
    </form>
  );
}
