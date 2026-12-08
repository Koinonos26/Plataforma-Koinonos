"use client";
/**
 * Asistente de triaje (12 ítems en 6 pasos). Si en el paso de seguridad hay
 * una respuesta afirmativa, se envía de inmediato: a una persona en crisis no
 * se le hacen más preguntas.
 */
import Link from "next/link";
import { useRef, useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { ChoiceGroup, Check, Field, Input } from "@/shared/ui/form";
import { Progress } from "@/shared/ui/progress";
import { WellbeingLight } from "@/shared/ui/wellbeing-light";
import { DosCaminos } from "@/modules/patient-portal/ui/dos-caminos";
import {
  compulsiveTypeOptions, consultantTypeOptions, functionalImpactOptions, medicationOptions, metabolicSleepOptions,
  phq4Items, phq4Options, psychometryOptions, questionText, substanceOptions,
} from "../domain/questions";
import type { EntryChannel, Insurance, TriageAnswers, TriageResult } from "../domain/engine";
import { lightCopy, messageCopy } from "../domain/messages";

type Draft = Partial<{
  insurance: Insurance;
  q1: TriageAnswers["q1"];
  q2: string;
  suicidePlan48h: boolean;
  acutePsychosis: boolean;
  severeWithdrawal: boolean;
  vif: boolean;
  vifMinor: boolean;
  q6: (0 | 1 | 2 | 3 | undefined)[];
  q7: number;
  q8: TriageAnswers["q8"];
  q9: TriageAnswers["q9"];
  q10severe: boolean;
  q10types: TriageAnswers["q10"]["types"];
  q11: TriageAnswers["q11"]["request"];
  q11child: boolean;
  q12: number;
}>;

const yesNo = [
  { value: "no", label: "No" },
  { value: "yes", label: "Sí" },
] as const;
const yn = (v: boolean | undefined) => (v === undefined ? undefined : v ? "yes" : "no");

const STEPS = 6;

function toAnswers(d: Draft): TriageAnswers {
  return {
    q1: d.q1 ?? "ADULT",
    q2: d.q2?.trim() || undefined,
    q3: { suicidePlan48h: !!d.suicidePlan48h, acutePsychosis: !!d.acutePsychosis },
    q4: { severeWithdrawal: !!d.severeWithdrawal },
    q5: { vifOrProtectiveOrder: !!d.vif, involvesMinor: !!d.vifMinor },
    q6: [d.q6?.[0] ?? 0, d.q6?.[1] ?? 0, d.q6?.[2] ?? 0, d.q6?.[3] ?? 0],
    q7: d.q7 ?? 0,
    q8: d.q8 ?? "NONE",
    q9: d.q9 ?? "NONE",
    q10: { severe: !!d.q10severe, types: d.q10types ?? [] },
    q11: { request: d.q11 ?? "NONE", wantsDirectChildPsychiatry: !!d.q11child },
    q12: d.q12 ?? 0,
  };
}

export function TriageWizard({ entryChannel }: { entryChannel: EntryChannel }) {
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>({ q6: [] });
  const [result, setResult] = useState<TriageResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const set = (patch: Draft) => setD((x) => ({ ...x, ...patch }));

  const go = (n: number) => {
    setStep(n);
    setError(null);
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  async function submit(draft: Draft) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ result: TriageResult }>("/api/triage", {
        body: { answers: toAnswers(draft), insurance: draft.insurance ?? "NONE", entryChannel },
      });
      setResult(r.result);
      requestAnimationFrame(() => headingRef.current?.focus());
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }

  if (result) return <TriageResultView result={result} headingRef={headingRef} />;

  const complete: boolean[] = [
    !!d.insurance && !!d.q1,
    d.suicidePlan48h !== undefined && d.acutePsychosis !== undefined && d.severeWithdrawal !== undefined,
    d.vif !== undefined && (!d.vif || d.vifMinor !== undefined),
    [0, 1, 2, 3].every((i) => d.q6?.[i] !== undefined) && d.q7 !== undefined,
    !!d.q8 && !!d.q9 && d.q10severe !== undefined,
    !!d.q11 && d.q12 !== undefined,
  ];

  const next = () => {
    if (!complete[step]) return setError("Responde todas las preguntas de este paso para continuar.");
    if (step === 1 && (d.suicidePlan48h || d.acutePsychosis || d.severeWithdrawal)) return submit(d);
    if (step === STEPS - 1) return submit(d);
    go(step + 1);
  };

  const titles = ["Cuéntanos sobre ti", "Tu seguridad primero", "Tu familia", "Cómo te has sentido", "Hábitos y tratamientos", "Lo que buscas"];

  return (
    <Card className="mx-auto max-w-2xl">
      <Progress value={step + 1} max={STEPS} label="Paso" />
      <h1 ref={headingRef} tabIndex={-1} className="mt-5 font-display text-2xl font-bold outline-none">{titles[step]}</h1>
      <form className="mt-5 space-y-7" onSubmit={(e) => { e.preventDefault(); next(); }} noValidate>
        {step === 0 && (
          <>
            <ChoiceGroup name="insurance" legend="¿Cuál es tu previsión de salud?" value={d.insurance} onChange={(v) => set({ insurance: v })}
              options={[{ value: "FONASA", label: "Fonasa" }, { value: "ISAPRE", label: "Isapre" }, { value: "NONE", label: "Particular / sin previsión" }, { value: "OTHER", label: "Otra (FF.AA., Capredena, Dipreca)" }]} />
            <ChoiceGroup name="q1" legend={questionText.q1} value={d.q1} onChange={(v) => set({ q1: v })} options={consultantTypeOptions} />
            <Field id="q2" label={questionText.q2}>
              <Input id="q2" autoComplete="off" inputMode="text" maxLength={20} value={d.q2 ?? ""} onChange={(e) => set({ q2: e.target.value })} />
            </Field>
          </>
        )}
        {step === 1 && (
          <>
            <p>Estas preguntas nos ayudan a saber si necesitas ayuda inmediata. Responde con sinceridad: nadie te juzgará.</p>
            <ChoiceGroup name="q3a" legend="En las últimas 48 horas, ¿has tenido un plan para quitarte la vida?" value={yn(d.suicidePlan48h)} onChange={(v) => set({ suicidePlan48h: v === "yes" })} options={yesNo} />
            <ChoiceGroup name="q3b" legend="¿Has visto u oído cosas que otras personas no perciben, o sientes que pierdes el contacto con la realidad?" value={yn(d.acutePsychosis)} onChange={(v) => set({ acutePsychosis: v === "yes" })} options={yesNo} />
            <ChoiceGroup name="q4" legend={questionText.q4} value={yn(d.severeWithdrawal)} onChange={(v) => set({ severeWithdrawal: v === "yes" })} options={yesNo} />
          </>
        )}
        {step === 2 && (
          <>
            <ChoiceGroup name="q5" legend={questionText.q5} value={yn(d.vif)} onChange={(v) => set({ vif: v === "yes", vifMinor: v === "yes" ? d.vifMinor : false })} options={yesNo} />
            {d.vif && (
              <ChoiceGroup name="q5b" legend="¿Hay un niño, niña o adolescente involucrado?" value={yn(d.vifMinor)} onChange={(v) => set({ vifMinor: v === "yes" })} options={yesNo} />
            )}
          </>
        )}
        {step === 3 && (
          <>
            <p className="font-semibold">{questionText.q6}</p>
            {phq4Items.map((text, i) => (
              <ChoiceGroup key={i} name={`q6-${i}`} legend={text} value={d.q6?.[i]}
                onChange={(v) => { const arr = [...(d.q6 ?? [])]; arr[i] = v as 0 | 1 | 2 | 3; set({ q6: arr }); }}
                options={phq4Options} />
            ))}
            <ChoiceGroup name="q7" legend={questionText.q7} value={d.q7} onChange={(v) => set({ q7: v })} options={functionalImpactOptions} />
          </>
        )}
        {step === 4 && (
          <>
            <ChoiceGroup name="q8" legend={questionText.q8} value={d.q8} onChange={(v) => set({ q8: v })} options={medicationOptions} />
            <ChoiceGroup name="q9" legend={questionText.q9} value={d.q9} onChange={(v) => set({ q9: v })} options={substanceOptions} />
            <fieldset>
              <legend className="font-display text-lg font-bold">{questionText.q10}</legend>
              <div className="mt-2">
                {compulsiveTypeOptions.map((o) => (
                  <Check key={o.value} id={`q10-${o.value}`} label={o.label} checked={(d.q10types ?? []).includes(o.value)}
                    onChange={(c) => set({ q10types: c ? [...(d.q10types ?? []), o.value] : (d.q10types ?? []).filter((t) => t !== o.value) })} />
                ))}
              </div>
            </fieldset>
            <ChoiceGroup name="q10s" legend="¿Sientes que esa conducta se salió de control y afecta tu vida?" value={yn(d.q10severe)} onChange={(v) => set({ q10severe: v === "yes" })} options={yesNo} />
          </>
        )}
        {step === 5 && (
          <>
            <ChoiceGroup name="q11" legend={questionText.q11} value={d.q11} onChange={(v) => set({ q11: v })} options={psychometryOptions} />
            {d.q1 === "MINOR_UNDER_18" && (
              <Check id="q11c" label="Busco una hora directa con psiquiatría infanto-juvenil" checked={!!d.q11child} onChange={(c) => set({ q11child: c })} />
            )}
            <ChoiceGroup name="q12" legend={questionText.q12} value={d.q12} onChange={(v) => set({ q12: v })} options={metabolicSleepOptions} />
          </>
        )}
        {error && <Alert tone="danger" live="assertive">{error}</Alert>}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
          {step > 0 ? <Button type="button" variant="ghost" onClick={() => go(step - 1)}>Volver</Button> : <span />}
          <Button type="submit" variant={step === STEPS - 1 ? "cta" : "primary"} disabled={busy}>
            {busy ? "Enviando…" : step === STEPS - 1 ? "Ver mis resultados" : "Continuar"}
          </Button>
        </div>
      </form>
      <p className="mt-6 text-sm text-koinonos-primary/70">
        Tus respuestas se guardan cifradas y solo las ve el equipo clínico que te atienda.
      </p>
    </Card>
  );
}

function EmergencyButton({ dial, label }: { dial: string; label: string }) {
  const href = `tel:${dial.replace(/\s/g, "")}`;
  return (
    <a
      href={href}
      onClick={() => { void api("/api/triage/emergency-click", { body: { line: dial } }).catch(() => undefined); }}
      className="k-btn k-btn-cta min-h-14 w-full text-lg"
    >
      Llamar a {label}: {dial}
    </a>
  );
}

function TriageResultView({ result, headingRef }: { result: TriageResult; headingRef: React.RefObject<HTMLHeadingElement | null> }) {
  if (result.checkoutBlocked) {
    const m = messageCopy.VITAL_CONTAINMENT;
    return (
      <Card className="mx-auto max-w-2xl border-2 border-light-red">
        <h1 ref={headingRef} tabIndex={-1} className="font-display text-2xl font-bold outline-none">{m.title}</h1>
        <p className="mt-3 text-lg">{m.text}</p>
        <div className="mt-6 grid gap-3">
          {result.emergencyLines.map((l) => <EmergencyButton key={l.dial} dial={l.dial} label={l.label} />)}
          <EmergencyButton dial="131" label="SAMU" />
        </div>
        <p className="mt-6">Nuestro equipo recibió una alerta. Cuando estés a salvo, puedes volver a escribirnos.</p>
      </Card>
    );
  }
  const light = lightCopy[result.light];
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Card>
        <h1 ref={headingRef} tabIndex={-1} className="font-display text-2xl font-bold outline-none">Tus resultados</h1>
        <div className="mt-4"><WellbeingLight light={result.light} /></div>
        <p className="mt-3 text-lg">{light.text}</p>
        <p className="mt-2 text-sm text-koinonos-primary/70">
          Esto no es un diagnóstico: es una orientación para elegir cómo empezar. Un profesional revisará tu caso en la primera sesión.
        </p>
      </Card>
      {result.messages.filter((c) => c !== "VITAL_CONTAINMENT").map((c) => (
        <Alert key={c} tone={messageCopy[c].tone === "danger" ? "danger" : messageCopy[c].tone === "warning" ? "warning" : "info"} title={messageCopy[c].title}>
          {messageCopy[c].text}
        </Alert>
      ))}
      <section aria-labelledby="dos-caminos">
        <h2 id="dos-caminos" className="font-display text-2xl font-bold">Dos caminos para empezar</h2>
        <div className="mt-4">
          <DosCaminos {...result.paths} recommended={result.recommendedPlans}
            actionFor={(plan) => (
              <Link className="k-btn k-btn-primary w-full" href={`/registro?plan=${plan}`}>Elegir {plan === "FONASA" ? "Plan Fonasa" : `plan ${plan}`}</Link>
            )} />
        </div>
      </section>
    </div>
  );
}
