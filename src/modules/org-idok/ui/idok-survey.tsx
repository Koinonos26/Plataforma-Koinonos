"use client";
/**
 * Encuesta IDOK-42 pública (QR). Sin cuenta ni datos personales: solo unidad,
 * tipo de respondente y respuestas 1–5. Se responde por bloques para que sea
 * más liviana en el teléfono.
 */
import { useMemo, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Alert } from "@/shared/ui/alert";
import { ChoiceGroup, Field, Select } from "@/shared/ui/form";
import { Progress } from "@/shared/ui/progress";
import { blockApplies, blockLabel, idokBlocks, itemsFor, respondentLabel, scaleAnchors, type IdokBlock, type RespondentType, type SurveyForm } from "../domain/idok";

export function IdokSurvey({ token, form, alreadyAnswered }: { token: string; form: SurveyForm; alreadyAnswered: boolean }) {
  const [unitId, setUnitId] = useState("");
  const [type, setType] = useState<RespondentType | undefined>();
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const types: RespondentType[] = form.includesPastoral ? ["COLLABORATOR", "LEADER", "PASTOR", "PASTOR_SPOUSE"] : ["COLLABORATOR", "LEADER"];
  const blocks: IdokBlock[] = useMemo(
    () => (type ? idokBlocks.filter((b) => blockApplies(b, type, form.includesPastoral)) : []),
    [type, form.includesPastoral],
  );
  const items = type ? itemsFor(form, type) : [];
  const answered = items.filter((i) => answers[i.code] !== undefined).length;

  if (done) {
    return (
      <Alert tone="success" title="¡Gracias por responder!">
        Tus respuestas quedaron guardadas de forma anónima. Los resultados se entregan solo en grupos de 5 o más personas.
        Si algo de lo que respondiste te removió y quieres conversarlo, puedes llamar al <a className="underline" href="tel:*4141">*4141</a> (gratuito, 24 horas).
      </Alert>
    );
  }
  if (!form.isOpen) {
    return <Alert tone="info" title="La encuesta no está abierta">Esta encuesta recibe respuestas entre el {fmt(form.opensOn)} y el {fmt(form.closesOn)}.</Alert>;
  }

  const current = step > 0 ? blocks[step - 1] : undefined;
  const blockItems = current ? items.filter((i) => i.block === current) : [];
  const blockComplete = blockItems.every((i) => answers[i.code] !== undefined);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/e/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrf() },
        credentials: "same-origin",
        body: JSON.stringify({ unitId, respondentType: type, answers: Object.fromEntries(items.map((i) => [i.code, answers[i.code]])) }),
      });
      if (res.ok) { setDone(true); return; }
      const b = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      setError(b.message ?? (res.status === 429 ? "Hay muchas respuestas desde esta red. Intenta de nuevo en unos minutos." : "No pudimos guardar tus respuestas. Intenta de nuevo."));
    } catch {
      setError("Sin conexión. Revisa tu internet e intenta de nuevo; tus respuestas siguen en pantalla.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {alreadyAnswered && step === 0 && (
        <Alert tone="info">Desde este equipo ya se respondió esta encuesta. Si lo compartes con otra persona, puede responder igual; si fuiste tú, no es necesario repetir.</Alert>
      )}
      {type && step > 0 && <Progress value={answered} max={items.length} label="Avance" />}

      {step === 0 && (
        <div className="space-y-5">
          <Field id="idok-unit" label="¿En qué área o lugar trabajas?" hint="Si tu área tiene menos de 5 respuestas, se informa junto con otras.">
            <Select id="idok-unit" value={unitId} onChange={(e) => setUnitId(e.target.value)} required>
              <option value="">Elige una opción</option>
              {form.units.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </Select>
          </Field>
          <ChoiceGroup name="idok-type" legend="¿Cuál es tu rol?" value={type} onChange={(v) => { setType(v); setAnswers({}); }}
            options={types.map((t) => ({ value: t, label: respondentLabel[t] }))} />
          <Button disabled={!unitId || !type} onClick={() => setStep(1)}>Comenzar</Button>
        </div>
      )}

      {current && (
        <section aria-labelledby="idok-block" className="space-y-5">
          <h2 id="idok-block" className="font-display text-xl font-bold">{blockLabel[current]} <span className="text-base font-normal">· parte {step} de {blocks.length}</span></h2>
          {current === "BAT12" && <p>Piensa en las últimas cuatro semanas. ¿Con qué frecuencia te ocurre lo siguiente?</p>}
          {current !== "BAT12" && <p>Indica qué tan de acuerdo estás con cada frase.</p>}
          {blockItems.map((it, n) => (
            <fieldset key={it.code} className="rounded-[0.625rem] border border-koinonos-border bg-white p-4">
              <legend className="px-1 font-semibold">{n + 1}. {it.text}</legend>
              <div className="mt-3 grid gap-2 sm:grid-cols-5">
                {scaleAnchors[current].map((anchor, k) => {
                  const v = k + 1, id = `${it.code}-${v}`, checked = answers[it.code] === v;
                  return (
                    <label key={id} htmlFor={id} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-[0.5rem] border px-3 py-2 text-sm ${checked ? "border-koinonos-secondary bg-koinonos-tint-secondary" : "border-koinonos-border hover:bg-koinonos-bg"}`}>
                      <input id={id} type="radio" name={it.code} className="size-5 accent-koinonos-secondary" checked={checked}
                        onChange={() => setAnswers((a) => ({ ...a, [it.code]: v }))} />
                      <span>{anchor}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
          {error && <Alert tone="danger" live="assertive">{error}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={busy}>Volver</Button>
            {step < blocks.length
              ? <Button disabled={!blockComplete} onClick={() => { setStep((s) => s + 1); window.scrollTo({ top: 0 }); }}>Siguiente</Button>
              : <Button variant="cta" disabled={!blockComplete || busy} onClick={send}>{busy ? "Enviando…" : "Enviar respuestas"}</Button>}
          </div>
        </section>
      )}
    </div>
  );
}

function csrf(): string {
  return document.cookie.split("; ").find((c) => c.startsWith("k_csrf="))?.split("=")[1] ?? "";
}

function fmt(d: string): string {
  return new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "long", year: "numeric" });
}
