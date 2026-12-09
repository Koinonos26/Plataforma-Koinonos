"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import {
  formulationFields, frequencyLabel, type FormulationContent, type PlanContent,
} from "../domain/episodes";

const area = "block w-full rounded-[0.625rem] border border-koinonos-border bg-white p-3";

function useSave() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  async function save(path: string, body: unknown, ok: string): Promise<boolean> {
    setBusy(true);
    setMsg(null);
    try {
      await api(path, { body });
      setMsg({ tone: "success", text: ok });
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
  return { busy, save, feedback };
}

/* -------------------------------------------------------------------------- */

export function OpenEpisodeForm({ patientId }: { patientId: string }) {
  const [reason, setReason] = useState("");
  const { busy, save, feedback } = useSave();
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await save(`/api/clinico/pacientes/${patientId}/episodios`, { reason }, "Episodio abierto.")) setReason(""); }}>
      <Field id="ep-reason" label="Motivo de consulta" hint="Con las palabras del paciente, tal como lo contó. Queda fijo durante todo el episodio.">
        <textarea id="ep-reason" className={area} rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" disabled={busy || reason.trim().length < 5}>Abrir episodio de atención</Button>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

const emptyFormulation: FormulationContent = { presenting: "", predisposing: "", precipitating: "", perpetuating: "", protective: "", hypothesis: "" };

export function FormulationForm({ episodeId, initial, nextVersion }: { episodeId: string; initial: FormulationContent | null; nextVersion: number }) {
  const [c, setC] = useState<FormulationContent>(initial ?? emptyFormulation);
  const { busy, save, feedback } = useSave();
  const path = `/api/clinico/episodios/${episodeId}/formulacion`;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(path, { content: c, sign: false }, "Borrador guardado."); }} noValidate>
      <p className="text-sm">Versión {nextVersion}. Los campos marcados con * son necesarios para firmar.</p>
      {formulationFields.map((f) => (
        <Field key={f.key} id={`fo-${f.key}`} label={`${f.label}${f.required ? " *" : ""}`} hint={f.hint}>
          <textarea id={`fo-${f.key}`} className={area} rows={f.key === "hypothesis" || f.key === "presenting" ? 4 : 3} maxLength={4000}
            value={c[f.key]} onChange={(e) => setC({ ...c, [f.key]: e.target.value })} />
        </Field>
      ))}
      {feedback}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="ghost" disabled={busy}>Guardar borrador</Button>
        <Button type="button" disabled={busy} onClick={() => void save(path, { content: c, sign: true }, `Formulación versión ${nextVersion} firmada.`)}>Firmar formulación</Button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

const emptyPlan: PlanContent = { interventions: "", frequency: "WEEKLY", estimatedSessions: 10, measures: ["PHQ9", "GAD7"], otherMeasures: "", agreedWithPatient: false };
const romOptions = [
  { value: "PHQ9", label: "PHQ-9 (ánimo)" },
  { value: "GAD7", label: "GAD-7 (ansiedad)" },
  { value: "BAT12", label: "BAT-12 (agotamiento laboral)" },
] as const;

export function PlanForm({ episodeId, initial, nextVersion, activeGoals }: { episodeId: string; initial: PlanContent | null; nextVersion: number; activeGoals: number }) {
  const [c, setC] = useState<PlanContent>(initial ? { ...initial, agreedWithPatient: false } : emptyPlan);
  const { busy, save, feedback } = useSave();
  const path = `/api/clinico/episodios/${episodeId}/plan`;
  const toggle = (m: PlanContent["measures"][number], on: boolean) =>
    setC({ ...c, measures: on ? [...new Set([...c.measures, m])] : c.measures.filter((x) => x !== m) });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(path, { content: c, sign: false }, "Borrador guardado."); }} noValidate>
      <p className="text-sm">Versión {nextVersion}. Los objetivos se registran aparte, arriba; el plan necesita al menos uno en curso.</p>
      <Field id="pl-int" label="Intervenciones previstas *" hint="Enfoque y técnicas que usarás para cada objetivo.">
        <textarea id="pl-int" className={area} rows={4} maxLength={4000} value={c.interventions} onChange={(e) => setC({ ...c, interventions: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="pl-freq" label="Frecuencia">
          <Select id="pl-freq" value={c.frequency} onChange={(e) => setC({ ...c, frequency: e.target.value as PlanContent["frequency"] })}>
            {Object.entries(frequencyLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field id="pl-n" label="Sesiones estimadas">
          <Input id="pl-n" type="number" min={1} max={60} value={c.estimatedSessions} onChange={(e) => setC({ ...c, estimatedSessions: Number(e.target.value) || 1 })} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 font-semibold">Medición de resultados (ROM)</legend>
        {romOptions.map((o) => <Check key={o.value} id={`pl-${o.value}`} label={o.label} checked={c.measures.includes(o.value)} onChange={(v) => toggle(o.value, v)} />)}
      </fieldset>
      <Field id="pl-other" label="Otros instrumentos" hint="Opcional.">
        <Input id="pl-other" maxLength={500} value={c.otherMeasures} onChange={(e) => setC({ ...c, otherMeasures: e.target.value })} />
      </Field>
      <Check id="pl-agreed" label="Revisé este plan y sus objetivos con el paciente (o su representante) y está de acuerdo." checked={c.agreedWithPatient} onChange={(v) => setC({ ...c, agreedWithPatient: v })} />
      {feedback}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="ghost" disabled={busy}>Guardar borrador</Button>
        <Button type="button" disabled={busy || activeGoals < 1} onClick={() => void save(path, { content: c, sign: true }, `Plan versión ${nextVersion} firmado.`)}>Firmar plan</Button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------- */

export function GoalForm({ episodeId }: { episodeId: string }) {
  const [title, setTitle] = useState("");
  const [criterion, setCriterion] = useState("");
  const { busy, save, feedback } = useSave();
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await save(`/api/clinico/episodios/${episodeId}/objetivos`, { title, criterion }, "Objetivo agregado.")) { setTitle(""); setCriterion(""); }
    }}>
      <Field id="go-title" label="Objetivo" hint='Con palabras del paciente. Ej.: "Volver a dormir de corrido".'>
        <Input id="go-title" maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field id="go-crit" label="Cómo sabremos que se logró" hint='Algo observable. Ej.: "Duerme 6 horas o más, 5 noches por semana, durante 1 mes".'>
        <Input id="go-crit" maxLength={300} value={criterion} onChange={(e) => setCriterion(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" size="sm" disabled={busy || title.trim().length < 5 || criterion.trim().length < 5}>Agregar objetivo</Button>
    </form>
  );
}
