"use client";
/**
 * Asistente del tamizaje v2. Arma los pasos según la ruta (adulto o niño,
 * niña o adolescente) y la edad. Si una respuesta indica riesgo vital (ASQ
 * pregunta 5, percepciones inusuales o abstinencia), se envía de inmediato:
 * a una persona en crisis no se le hacen más preguntas.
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
import { triage as cfg } from "@/config/koinonos.config";
import * as Q from "../domain/questions";
import type { AsqAnswers, CrafftAnswers, EntryChannel, Insurance, TriageAnswersInput, TriageResult } from "../domain/engine";
import { lightCopy, messageCopy } from "../domain/messages";

type YNU = "YES" | "NO" | "UNKNOWN";
type Viol = "YES" | "NO" | "DECLINE";
type Psy = (typeof Q.psychometryOptions)[number]["value"];
type Med = (typeof Q.medicationOptions)[number]["value"];
type Comp = (typeof Q.compulsiveTypeOptions)[number]["value"];

interface Draft {
  insurance?: Insurance;
  q1?: "ADULT" | "MINOR_UNDER_18" | "COUPLE_FAMILY";
  q2?: string;
  // Adultos
  phq4: (number | undefined)[];
  functional?: number;
  asq: Partial<AsqAnswers>;
  psychosis?: boolean;
  withdrawal?: boolean;
  violence?: Viol;
  violenceMinor?: boolean;
  protectiveOrder?: YNU;
  auditFreq?: number;
  auditQty?: number;
  auditBinge?: number;
  drugs?: "NONE" | "ANY";
  compulsive: Comp[];
  compulsiveNone?: boolean;
  sleepMetabolic?: number;
  medication?: Med;
  psychometry?: Psy;
  // Cuidador
  age?: number;
  psc17: (number | undefined)[];
  pscImpact?: number;
  selfHarm?: YNU;
  childViolence?: Viol;
  bullying?: YNU;
  childPsychometry?: Psy;
  childMedication?: Med;
  directPsych?: boolean;
  childSleep?: number;
  // NNA
  assent?: boolean;
  youthSkipped?: boolean;
  yAsq: Partial<AsqAnswers>;
  psc17y: (number | undefined)[];
  crafft: Partial<CrafftAnswers>;
}

const emptyDraft: Draft = { phq4: [], asq: {}, compulsive: [], psc17: [], yAsq: {}, psc17y: [], crafft: {} };

const yn = (v: boolean | undefined) => (v === undefined ? undefined : v ? "yes" : "no");
const all = (arr: (number | undefined)[], n: number) => Array.from({ length: n }, (_, i) => arr[i]).every((x) => x !== undefined);
const asqKeys = ["wishDead", "betterOffDead", "thoughtsLastWeek", "pastAttempt"] as const;
const asqAny = (a: Partial<AsqAnswers>) => asqKeys.some((k) => a[k]);
const asqDone = (a: Partial<AsqAnswers>) => asqKeys.every((k) => a[k] !== undefined) && (!asqAny(a) || a.acuteNow !== undefined);
const asqFull = (a: Partial<AsqAnswers>): AsqAnswers => ({
  wishDead: !!a.wishDead, betterOffDead: !!a.betterOffDead, thoughtsLastWeek: !!a.thoughtsLastWeek, pastAttempt: !!a.pastAttempt,
  acuteNow: asqAny(a) ? !!a.acuteNow : undefined,
});
const crafftUsed = (c: Partial<CrafftAnswers>) => (c.alcoholDays ?? 0) + (c.cannabisDays ?? 0) + (c.otherDays ?? 0) > 0;
const crafftRest = ["relax", "alone", "forget", "friends", "trouble"] as const;

/** Respuestas para el motor. Con un corte por riesgo vital, lo no respondido va en su valor neutro. */
function toAnswers(d: Draft): TriageAnswersInput {
  const n = (arr: (number | undefined)[], len: number) => Array.from({ length: len }, (_, i) => arr[i] ?? 0);
  if (d.q1 === "MINOR_UNDER_18") {
    const age = d.age ?? 0;
    const youth = age >= cfg.youth.asqMinAge && d.assent && !d.youthSkipped
      ? {
          assent: true as const,
          asq: asqFull(d.yAsq),
          ...(age >= cfg.youth.selfReportMinAge && all(d.psc17y, 17) ? { psc17y: n(d.psc17y, 17) } : {}),
          ...(age >= cfg.youth.selfReportMinAge && d.crafft.car !== undefined
            ? { crafft: { alcoholDays: d.crafft.alcoholDays ?? 0, cannabisDays: d.crafft.cannabisDays ?? 0, otherDays: d.crafft.otherDays ?? 0, car: !!d.crafft.car,
                ...(crafftUsed(d.crafft) ? Object.fromEntries(crafftRest.map((k) => [k, !!d.crafft[k]])) : {}) } }
            : {}),
        }
      : undefined;
    return {
      q1: "MINOR_UNDER_18",
      q2: d.q2?.trim() || undefined,
      age,
      psc17: age >= cfg.psc17.minAge ? n(d.psc17, 17) : undefined,
      pscImpact: d.pscImpact,
      selfHarmReport: d.selfHarm ?? "NO",
      violence: d.childViolence ?? "NO",
      bullying: d.bullying ?? "NO",
      psychometry: d.childPsychometry ?? "NONE",
      medication: d.childMedication ?? "NONE",
      sleep: d.childSleep ?? 0,
      wantsDirectChildPsychiatry: !!d.directPsych,
      youth,
    };
  }
  const phq4 = n(d.phq4, 4) as [number, number, number, number];
  return {
    q1: d.q1 === "COUPLE_FAMILY" ? "COUPLE_FAMILY" : "ADULT",
    phq4,
    functional: phq4.some((x) => x > 0) ? (d.functional ?? 0) : undefined,
    asq: asqFull(d.asq),
    psychosis: !!d.psychosis,
    withdrawal: !!d.withdrawal,
    violence: d.violence ?? "NO",
    protectiveOrder: d.protectiveOrder ?? "NO",
    violenceInvolvesMinor: d.violence === "YES" && !!d.violenceMinor,
    audit: (d.auditFreq ?? 0) === 0 ? { frequency: 0 } : { frequency: d.auditFreq!, quantity: d.auditQty ?? 0, binge: d.auditBinge ?? 0 },
    drugs: d.drugs ?? "NONE",
    compulsive: d.compulsive,
    sleepMetabolic: d.sleepMetabolic ?? 0,
    medication: d.medication ?? "NONE",
    psychometry: d.psychometry ?? "NONE",
  };
}

interface Step {
  key: string;
  title: string;
  intro?: string;
  complete: (d: Draft) => boolean;
  /** true si, con lo respondido, hay que enviar de inmediato (riesgo vital). */
  stop?: (d: Draft) => boolean;
  /** true si el envío ocurre en este paso aunque no sea el último (NNA que no responde su parte). */
  finish?: (d: Draft) => boolean;
  render: (d: Draft, set: (p: Partial<Draft>) => void) => React.ReactNode;
}

function AsqBlock({ prefix, value, onChange }: { prefix: string; value: Partial<AsqAnswers>; onChange: (v: Partial<AsqAnswers>) => void }) {
  return (
    <>
      {asqKeys.map((k) => (
        <ChoiceGroup key={k} name={`${prefix}-${k}`} legend={Q.asqItems[k]} value={yn(value[k])}
          onChange={(v) => onChange({ ...value, [k]: v === "yes" })} options={Q.yesNoOptions} />
      ))}
      {asqAny(value) && (
        <ChoiceGroup name={`${prefix}-acute`} legend={Q.asqAcuteText} value={yn(value.acuteNow)}
          onChange={(v) => onChange({ ...value, acuteNow: v === "yes" })} options={Q.yesNoOptions} />
      )}
    </>
  );
}

function ScaleList({ prefix, items, options, values, onChange }: {
  prefix: string; items: readonly string[]; options: readonly { value: number; label: string }[];
  values: (number | undefined)[]; onChange: (v: (number | undefined)[]) => void;
}) {
  return (
    <>
      {items.map((text, i) => (
        <ChoiceGroup key={i} name={`${prefix}-${i}`} legend={text} value={values[i]}
          onChange={(v) => { const arr = [...values]; arr[i] = v; onChange(arr); }} options={options} />
      ))}
    </>
  );
}

function DaysField({ id, label, value, onChange }: { id: string; label: string; value: number | undefined; onChange: (v: number | undefined) => void }) {
  return (
    <Field id={id} label={label} hint="Escribe 0 si ninguno.">
      <Input id={id} type="number" inputMode="numeric" min={0} max={366} value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Math.max(0, Math.min(366, Math.trunc(Number(e.target.value)))))} />
    </Field>
  );
}

const startStep: Step = {
  key: "start",
  title: "Cuéntanos sobre ti",
  intro: Q.transitions.start,
  complete: (d) => !!d.insurance && !!d.q1,
  render: (d, set) => (
    <>
      <ChoiceGroup name="insurance" legend="¿Cuál es tu previsión de salud?" value={d.insurance} onChange={(v) => set({ insurance: v })}
        options={[{ value: "FONASA", label: "Fonasa" }, { value: "ISAPRE", label: "Isapre" }, { value: "NONE", label: "Particular / sin previsión" }, { value: "OTHER", label: "Otra (FF.AA., Capredena, Dipreca)" }]} />
      <ChoiceGroup name="q1" legend="¿Para quién buscas ayuda?" value={d.q1} onChange={(v) => set({ q1: v })} options={Q.consultantTypeOptions} />
    </>
  ),
};

const adultSteps: Step[] = [
  {
    key: "feelings",
    title: "Cómo te has sentido",
    intro: Q.transitions.feelings,
    complete: (d) => all(d.phq4, 4) && (d.phq4.every((x) => x === 0) || d.functional !== undefined),
    render: (d, set) => (
      <>
        <p className="font-semibold">{Q.phq4Stem}</p>
        <ScaleList prefix="phq4" items={Q.phq4Items} options={Q.phq4Options} values={d.phq4} onChange={(v) => set({ phq4: v })} />
        {all(d.phq4, 4) && d.phq4.some((x) => (x ?? 0) > 0) && (
          <>
            <p className="text-koinonos-primary/80">{Q.transitions.impact}</p>
            <ChoiceGroup name="functional" legend={Q.functionalText} value={d.functional} onChange={(v) => set({ functional: v })} options={Q.functionalOptions} />
          </>
        )}
      </>
    ),
  },
  {
    key: "safety",
    title: "Tu seguridad",
    intro: Q.transitions.safety,
    complete: (d) => asqDone(d.asq) && d.psychosis !== undefined && d.withdrawal !== undefined,
    stop: (d) => !!d.asq.acuteNow || !!d.psychosis || !!d.withdrawal,
    render: (d, set) => (
      <>
        <AsqBlock prefix="asq" value={d.asq} onChange={(v) => set({ asq: v })} />
        <ChoiceGroup name="psychosis" legend={Q.psychosisText} value={yn(d.psychosis)} onChange={(v) => set({ psychosis: v === "yes" })} options={Q.yesNoOptions} />
        <ChoiceGroup name="withdrawal" legend={Q.withdrawalText} value={yn(d.withdrawal)} onChange={(v) => set({ withdrawal: v === "yes" })} options={Q.yesNoOptions} />
      </>
    ),
  },
  {
    key: "home",
    title: "Tu seguridad en casa",
    complete: (d) => !!d.violence && !!d.protectiveOrder && (d.violence !== "YES" || d.violenceMinor !== undefined),
    render: (d, set) => (
      <>
        <ChoiceGroup name="violence" legend={Q.violenceText} value={d.violence} onChange={(v) => set({ violence: v })} options={Q.violenceOptions} />
        {d.violence === "YES" && (
          <ChoiceGroup name="violence-minor" legend={Q.violenceMinorText} value={yn(d.violenceMinor)} onChange={(v) => set({ violenceMinor: v === "yes" })} options={Q.yesNoOptions} />
        )}
        <ChoiceGroup name="order" legend={Q.protectiveOrderText} value={d.protectiveOrder} onChange={(v) => set({ protectiveOrder: v })} options={Q.protectiveOrderOptions} />
      </>
    ),
  },
  {
    key: "substances",
    title: "Alcohol y otras sustancias",
    intro: Q.transitions.substances,
    complete: (d) => d.auditFreq !== undefined && (d.auditFreq === 0 || (d.auditQty !== undefined && d.auditBinge !== undefined))
      && !!d.drugs && (d.compulsive.length > 0 || !!d.compulsiveNone),
    render: (d, set) => (
      <>
        <ChoiceGroup name="audit1" legend={Q.auditFrequencyText} value={d.auditFreq} onChange={(v) => set({ auditFreq: v })} options={Q.auditFrequencyOptions} />
        {(d.auditFreq ?? 0) > 0 && (
          <>
            <ChoiceGroup name="audit2" legend={Q.auditQuantityText} value={d.auditQty} onChange={(v) => set({ auditQty: v })} options={Q.auditQuantityOptions} />
            <ChoiceGroup name="audit3" legend={Q.auditBingeText} value={d.auditBinge} onChange={(v) => set({ auditBinge: v })} options={Q.auditBingeOptions} />
          </>
        )}
        <ChoiceGroup name="drugs" legend={Q.drugsText} value={d.drugs} onChange={(v) => set({ drugs: v })} options={Q.drugsOptions} />
        <fieldset>
          <legend className="font-display text-lg font-bold">{Q.compulsiveText}</legend>
          <div className="mt-2">
            {Q.compulsiveTypeOptions.map((o) => (
              <Check key={o.value} id={`comp-${o.value}`} label={o.label} checked={d.compulsive.includes(o.value)}
                onChange={(c) => set({ compulsiveNone: false, compulsive: c ? [...d.compulsive, o.value] : d.compulsive.filter((t) => t !== o.value) })} />
            ))}
            <Check id="comp-none" label="Ninguna" checked={!!d.compulsiveNone} onChange={(c) => set({ compulsiveNone: c, compulsive: c ? [] : d.compulsive })} />
          </div>
        </fieldset>
      </>
    ),
  },
  {
    key: "body",
    title: "Descanso y salud física",
    intro: Q.transitions.body,
    complete: (d) => d.sleepMetabolic !== undefined,
    render: (d, set) => (
      <ChoiceGroup name="sleep" legend={Q.sleepMetabolicText} value={d.sleepMetabolic} onChange={(v) => set({ sleepMetabolic: v })} options={Q.metabolicSleepOptions} />
    ),
  },
  {
    key: "treatments",
    title: "Tratamientos anteriores",
    intro: Q.transitions.treatments,
    complete: (d) => !!d.medication && !!d.psychometry,
    render: (d, set) => (
      <>
        <ChoiceGroup name="med" legend={Q.medicationText} value={d.medication} onChange={(v) => set({ medication: v })} options={Q.medicationOptions} />
        <ChoiceGroup name="psy" legend={Q.psychometryText} value={d.psychometry} onChange={(v) => set({ psychometry: v })} options={Q.psychometryOptions} />
      </>
    ),
  },
];

function childSteps(age: number | undefined): Step[] {
  const s: Step[] = [
    {
      key: "c-data",
      title: "Sobre tu hijo o hija",
      intro: Q.transitions.caregiverStart,
      complete: (d) => d.age !== undefined,
      render: (d, set) => (
        <>
          <Field id="age" label={Q.childAgeText}>
            <Input id="age" type="number" inputMode="numeric" min={0} max={17} value={d.age ?? ""}
              onChange={(e) => set({ age: e.target.value === "" ? undefined : Math.max(0, Math.min(17, Math.trunc(Number(e.target.value)))) })} />
          </Field>
          <Field id="q2" label={Q.schoolCodeText}>
            <Input id="q2" autoComplete="off" maxLength={20} value={d.q2 ?? ""} onChange={(e) => set({ q2: e.target.value })} />
          </Field>
        </>
      ),
    },
  ];
  if ((age ?? 0) >= cfg.psc17.minAge) {
    s.push({
      key: "c-psc",
      title: "Cómo lo ves últimamente",
      complete: (d) => all(d.psc17, 17) && (d.psc17.every((x) => x === 0) || d.pscImpact !== undefined),
      render: (d, set) => (
        <>
          <p className="font-semibold">{Q.psc17Stem}</p>
          <ScaleList prefix="psc" items={Q.psc17Items} options={Q.psc17Options} values={d.psc17} onChange={(v) => set({ psc17: v })} />
          {all(d.psc17, 17) && d.psc17.some((x) => (x ?? 0) > 0) && (
            <ChoiceGroup name="psc-impact" legend={Q.pscImpactText} value={d.pscImpact} onChange={(v) => set({ pscImpact: v })} options={Q.pscImpactOptions} />
          )}
        </>
      ),
    });
  }
  s.push(
    {
      key: "c-safety",
      title: "Su seguridad",
      intro: Q.transitions.caregiverSafety,
      complete: (d) => !!d.selfHarm && !!d.childViolence && !!d.bullying,
      render: (d, set) => (
        <>
          <ChoiceGroup name="selfharm" legend={Q.childSelfHarmText} value={d.selfHarm} onChange={(v) => set({ selfHarm: v })} options={Q.yesNoUnknownOptions} />
          <ChoiceGroup name="cviol" legend={Q.childViolenceText} value={d.childViolence} onChange={(v) => set({ childViolence: v })} options={Q.violenceOptions} />
          <ChoiceGroup name="bullying" legend={Q.childBullyingText} value={d.bullying} onChange={(v) => set({ bullying: v })} options={Q.yesNoUnknownOptions} />
        </>
      ),
    },
    {
      key: "c-dev",
      title: "Desarrollo y aprendizaje",
      complete: (d) => !!d.childPsychometry && !!d.childMedication,
      render: (d, set) => (
        <>
          <ChoiceGroup name="cpsy" legend={Q.psychometryText} value={d.childPsychometry} onChange={(v) => set({ childPsychometry: v })} options={Q.psychometryOptions} />
          <ChoiceGroup name="cmed" legend={Q.childMedicationText} value={d.childMedication} onChange={(v) => set({ childMedication: v })} options={Q.medicationOptions} />
          <Check id="cdirect" label={Q.childDirectPsychiatryText} checked={!!d.directPsych} onChange={(c) => set({ directPsych: c })} />
        </>
      ),
    },
    {
      key: "c-sleep",
      title: "Descanso",
      complete: (d) => d.childSleep !== undefined,
      render: (d, set) => (
        <ChoiceGroup name="csleep" legend={Q.childSleepText} value={d.childSleep} onChange={(v) => set({ childSleep: v })} options={Q.childSleepOptions} />
      ),
    },
  );
  if ((age ?? 0) >= cfg.youth.asqMinAge) {
    s.push(
      {
        key: "y-handover",
        title: "Ahora responde tu hijo o hija",
        intro: Q.transitions.youthHandover,
        complete: (d) => !!d.assent || !!d.youthSkipped,
        finish: (d) => !!d.youthSkipped,
        render: (d, set) => (
          <>
            <p>{Q.transitions.youthStart}</p>
            <Check id="assent" label={Q.youthAssentText} checked={!!d.assent} onChange={(c) => set({ assent: c, youthSkipped: c ? false : d.youthSkipped })} />
            <Check id="youth-skip" label="Prefiere no responder ahora o no está presente" checked={!!d.youthSkipped}
              onChange={(c) => set({ youthSkipped: c, assent: c ? false : d.assent })} />
          </>
        ),
      },
      {
        key: "y-safety",
        title: "Tu seguridad",
        intro: Q.transitions.youthSafety,
        complete: (d) => asqDone(d.yAsq),
        stop: (d) => !!d.yAsq.acuteNow,
        render: (d, set) => <AsqBlock prefix="yasq" value={d.yAsq} onChange={(v) => set({ yAsq: v })} />,
      },
    );
  }
  if ((age ?? 0) >= cfg.youth.selfReportMinAge) {
    s.push(
      {
        key: "y-psc",
        title: "Cómo te has sentido",
        complete: (d) => all(d.psc17y, 17),
        render: (d, set) => (
          <>
            <p className="font-semibold">{Q.psc17yStem}</p>
            <ScaleList prefix="pscy" items={Q.psc17yItems} options={Q.psc17yOptions} values={d.psc17y} onChange={(v) => set({ psc17y: v })} />
          </>
        ),
      },
      {
        key: "y-crafft",
        title: "Alcohol y otras sustancias",
        intro: Q.transitions.youthSubstances,
        complete: (d) => d.crafft.alcoholDays !== undefined && d.crafft.cannabisDays !== undefined && d.crafft.otherDays !== undefined
          && d.crafft.car !== undefined && (!crafftUsed(d.crafft) || crafftRest.every((k) => d.crafft[k] !== undefined)),
        render: (d, set) => (
          <>
            <p className="font-semibold">{Q.crafftPartAStem}</p>
            {(Object.keys(Q.crafftPartA) as (keyof typeof Q.crafftPartA)[]).map((k) => (
              <DaysField key={k} id={`crafft-${k}`} label={Q.crafftPartA[k]} value={d.crafft[k]} onChange={(v) => set({ crafft: { ...d.crafft, [k]: v } })} />
            ))}
            <ChoiceGroup name="crafft-car" legend={Q.crafftPartB.car} value={yn(d.crafft.car)} onChange={(v) => set({ crafft: { ...d.crafft, car: v === "yes" } })} options={Q.yesNoOptions} />
            {crafftUsed(d.crafft) && crafftRest.map((k) => (
              <ChoiceGroup key={k} name={`crafft-${k}`} legend={Q.crafftPartB[k]} value={yn(d.crafft[k])}
                onChange={(v) => set({ crafft: { ...d.crafft, [k]: v === "yes" } })} options={Q.yesNoOptions} />
            ))}
          </>
        ),
      },
    );
  }
  return s;
}

/** institution: enlace de convenio /c/<slug> ya validado en el servidor. */
export function TriageWizard({ entryChannel, institution }: { entryChannel: EntryChannel; institution?: { slug: string; name: string } }) {
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>(emptyDraft);
  const [result, setResult] = useState<TriageResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  const steps: Step[] = [startStep, ...(d.q1 === "MINOR_UNDER_18" ? childSteps(d.age) : d.q1 ? adultSteps : [])];
  const current = steps[Math.min(step, steps.length - 1)]!;
  const last = step >= steps.length - 1 && !!d.q1;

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
        body: { answers: toAnswers(draft), insurance: draft.insurance ?? "NONE", entryChannel, institution: institution?.slug },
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

  const next = () => {
    if (!current.complete(d)) return setError("Responde todas las preguntas de este paso para continuar.");
    if (current.stop?.(d) || current.finish?.(d) || last) return submit(d);
    go(step + 1);
  };

  return (
    <Card className="mx-auto max-w-2xl">
      {institution && step === 0 && (
        <p className="mb-4 rounded-[0.625rem] bg-koinonos-tint-accent px-4 py-3 text-sm">
          Ingresas por el convenio con <strong>{institution.name}</strong>. La institución no sabrá que hiciste este tamizaje ni verá tus respuestas.
        </p>
      )}
      <Progress value={step + 1} max={Math.max(steps.length, 2)} label="Paso" />
      <h1 ref={headingRef} tabIndex={-1} className="mt-5 font-display text-2xl font-bold outline-none">{current.title}</h1>
      {current.intro && <p className="mt-2 text-koinonos-primary/80">{current.intro}</p>}
      <form className="mt-5 space-y-7" onSubmit={(e) => { e.preventDefault(); next(); }} noValidate>
        {current.render(d, set)}
        {error && <Alert tone="danger" live="assertive">{error}</Alert>}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
          {step > 0 ? <Button type="button" variant="ghost" onClick={() => go(step - 1)}>Volver</Button> : <span />}
          <Button type="submit" variant={last ? "cta" : "primary"} disabled={busy}>
            {busy ? "Enviando…" : last || current.finish?.(d) ? "Ver resultados" : "Continuar"}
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
  if (result.outcome === "SAFETY_REVIEW") {
    const m = messageCopy.SAFETY_REVIEW;
    return (
      <Card className="mx-auto max-w-2xl border-2 border-light-orange">
        <h1 ref={headingRef} tabIndex={-1} className="font-display text-2xl font-bold outline-none">{m.title}</h1>
        <p className="mt-3 text-lg">{m.text}</p>
        <div className="mt-6 grid gap-3">
          {result.emergencyLines.map((l) => <EmergencyButton key={l.dial} dial={l.dial} label={l.label} />)}
          <EmergencyButton dial="131" label="SAMU" />
        </div>
        {result.messages.filter((c) => c !== "SAFETY_REVIEW").map((c) => (
          <Alert key={c} className="mt-4" tone={messageCopy[c].tone === "danger" ? "danger" : messageCopy[c].tone === "warning" ? "warning" : "info"} title={messageCopy[c].title}>
            {messageCopy[c].text}
          </Alert>
        ))}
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
