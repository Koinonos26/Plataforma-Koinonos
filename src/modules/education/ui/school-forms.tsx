"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import { Alert } from "@/shared/ui/alert";
import { education } from "@/config/koinonos.config";
import { protocolGuidance, protocolName, stepNames, type ProtocolCode } from "../domain/protocols";
import { cycleFromCourse, cycleLabel, cycles, type SchoolCycle } from "../domain/screening";
import { area, useSubmit } from "./use-submit";

const base = (schoolId: string) => `/api/institucional/colegios/${schoolId}`;

/* ---------------------------------------------------------------- protocolos */

export function OpenProtocolForm({ schoolId }: { schoolId: string }) {
  const router = useRouter();
  const [protocol, setProtocol] = useState<ProtocolCode>("SUICIDAL_BEHAVIOR");
  const [studentRef, setStudentRef] = useState("");
  const [courseLabel, setCourseLabel] = useState("");
  const [summary, setSummary] = useState("");
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/protocolos`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await submit({ protocol, studentRef, courseLabel: courseLabel || undefined, summary }, () => "Caso abierto. Los plazos corren desde ahora.");
      if (r?.id) router.push(`/institucional/colegios/${schoolId}/protocolos/${String(r.id)}`);
    }}>
      <Field id="pr-protocol" label="Protocolo">
        <Select id="pr-protocol" value={protocol} onChange={(e) => setProtocol(e.target.value as ProtocolCode)}>
          {education.protocols.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
        </Select>
      </Field>
      <Alert tone={protocol === "SUICIDAL_BEHAVIOR" ? "warning" : "info"} title={protocolName[protocol]}>
        <ul className="list-disc pl-5">{protocolGuidance[protocol].map((g) => <li key={g}>{g}</li>)}</ul>
      </Alert>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="pr-ref" label="Código interno del estudiante" hint="El que usa el colegio. No escribas el RUT ni el nombre.">
          <Input id="pr-ref" required value={studentRef} onChange={(e) => setStudentRef(e.target.value)} autoComplete="off" />
        </Field>
        <Field id="pr-course" label="Curso (opcional)"><Input id="pr-course" value={courseLabel} onChange={(e) => setCourseLabel(e.target.value)} placeholder="7.° básico A" /></Field>
      </div>
      <Field id="pr-summary" label="Hechos observados" hint="Describe lo ocurrido sin diagnósticos ni datos de salud. Máximo 1000 caracteres.">
        <textarea id="pr-summary" className={area} rows={4} maxLength={1000} value={summary} onChange={(e) => setSummary(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" disabled={busy || studentRef.trim().length < 2}>{busy ? "Abriendo…" : "Abrir caso"}</Button>
    </form>
  );
}

export function ProtocolStepForm({ schoolId, caseId, step }: { schoolId: string; caseId: string; step: 1 | 2 | 3 }) {
  const [note, setNote] = useState("");
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/protocolos/${caseId}/pasos`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ step, note }, () => (step === 3 ? "Caso cerrado." : "Paso registrado."))) setNote("");
    }}>
      <Field id={`step-${step}`} label={`Registrar: ${stepNames[step - 1]}`} hint="Qué se hizo, con quién y qué se acordó.">
        <textarea id={`step-${step}`} className={area} rows={3} required minLength={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" disabled={busy || note.trim().length < 3}>{busy ? "Guardando…" : step === 3 ? "Registrar y cerrar el caso" : "Registrar paso"}</Button>
    </form>
  );
}

export function ProtocolNoteForm({ schoolId, caseId }: { schoolId: string; caseId: string }) {
  const [note, setNote] = useState("");
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/protocolos/${caseId}/notas`);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await submit({ note }, () => "Nota agregada.")) setNote(""); }}>
      <Field id="pr-note" label="Nota en la bitácora" hint="Las notas no se editan ni se borran.">
        <textarea id="pr-note" className={area} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" variant="ghost" disabled={busy || note.trim().length < 3}>Agregar nota</Button>
    </form>
  );
}

/* ---------------------------------------------------------------- Fast-Track */

export function IssueReferralButton({ schoolId, caseId }: { schoolId: string; caseId?: string }) {
  const [code, setCode] = useState<string | null>(null);
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/derivaciones`);
  return (
    <div className="space-y-3">
      <Button type="button" variant="ghost" disabled={busy} onClick={async () => {
        const r = await submit({ caseId }, () => "Código emitido.");
        if (r?.code) setCode(String(r.code));
      }}>{busy ? "Emitiendo…" : "Emitir código Fast-Track Tramo 3"}</Button>
      {feedback}
      {code && (
        <Alert tone="success" title="Entrega este código a la familia">
          <p className="font-display text-2xl font-bold tracking-widest" aria-label={`Código ${code.split("").join(" ")}`}>{code}</p>
          <p className="mt-1">Lo ingresan en el triaje de koinonos.cl dentro de {education.fastTrackCodeDays} días. El colegio verá solo si se usó, nunca la ficha.</p>
        </Alert>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- CICO */

export function CicoEnrollForm({ schoolId }: { schoolId: string }) {
  const [f, setF] = useState<{ studentRef: string; courseLabel: string; mentorLabel: string; goalPct: number }>({ studentRef: "", courseLabel: "", mentorLabel: "", goalPct: education.cico.defaultGoalPct });
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/cico`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit(f, () => "Estudiante inscrito en CICO.")) setF({ ...f, studentRef: "" });
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="ci-ref" label="Código interno del estudiante" hint="No escribas el RUT ni el nombre."><Input id="ci-ref" required value={f.studentRef} onChange={(e) => setF({ ...f, studentRef: e.target.value })} autoComplete="off" /></Field>
        <Field id="ci-course" label="Curso"><Input id="ci-course" required value={f.courseLabel} onChange={(e) => setF({ ...f, courseLabel: e.target.value })} placeholder="6.° básico A" /></Field>
        <Field id="ci-mentor" label="Mentor o mentora" hint="Cargo o iniciales; no es obligatorio el nombre completo."><Input id="ci-mentor" required value={f.mentorLabel} onChange={(e) => setF({ ...f, mentorLabel: e.target.value })} /></Field>
        <Field id="ci-goal" label="Meta diaria (% de puntos)"><Input id="ci-goal" type="number" min={50} max={100} value={f.goalPct} onChange={(e) => setF({ ...f, goalPct: Number(e.target.value) })} /></Field>
      </div>
      {feedback}
      <Button type="submit" disabled={busy}>Inscribir</Button>
    </form>
  );
}

const todayChile = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });

export function CicoPointsForm({ schoolId, studentId, studentRef }: { schoolId: string; studentId: string; studentRef: string }) {
  const [f, setF] = useState({ day: todayChile(), pointsEarned: 0, pointsPossible: 10, checkedIn: true, checkedOut: true });
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/cico/${studentId}/puntos`);
  const pid = `cp-${studentId.slice(0, 8)}`;
  return (
    <form className="space-y-2" aria-label={`Registro diario de ${studentRef}`} onSubmit={async (e) => { e.preventDefault(); await submit(f, () => "Registro guardado."); }}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Field id={`${pid}-d`} label="Día"><Input id={`${pid}-d`} type="date" max={todayChile()} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></Field>
        <Field id={`${pid}-e`} label="Puntos logrados"><Input id={`${pid}-e`} type="number" min={0} max={f.pointsPossible} value={f.pointsEarned} onChange={(e) => setF({ ...f, pointsEarned: Number(e.target.value) })} /></Field>
        <Field id={`${pid}-p`} label="Puntos posibles"><Input id={`${pid}-p`} type="number" min={1} max={100} value={f.pointsPossible} onChange={(e) => setF({ ...f, pointsPossible: Number(e.target.value) })} /></Field>
        <div className="flex flex-col justify-end gap-1">
          <Check id={`${pid}-in`} label="Check-in" checked={f.checkedIn} onChange={(v) => setF({ ...f, checkedIn: v })} />
          <Check id={`${pid}-out`} label="Check-out" checked={f.checkedOut} onChange={(v) => setF({ ...f, checkedOut: v })} />
        </div>
      </div>
      {feedback}
      <Button type="submit" size="sm" disabled={busy}>Guardar día</Button>
    </form>
  );
}

/* ------------------------------------------------------------- capacitaciones */

export function TrainingForm({ schoolId }: { schoolId: string }) {
  const [f, setF] = useState({ title: "", heldOn: todayChile(), attendees: 10, facilitator: "", actaReference: "" });
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/capacitaciones`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ ...f, facilitator: f.facilitator || undefined, actaReference: f.actaReference || undefined }, () => "Capacitación registrada.")) {
        setF({ ...f, title: "", actaReference: "" });
      }
    }}>
      <Field id="tr-title" label="Tema"><Input id="tr-title" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="tr-date" label="Fecha"><Input id="tr-date" type="date" max={todayChile()} value={f.heldOn} onChange={(e) => setF({ ...f, heldOn: e.target.value })} /></Field>
        <Field id="tr-n" label="Asistentes"><Input id="tr-n" type="number" min={1} value={f.attendees} onChange={(e) => setF({ ...f, attendees: Number(e.target.value) })} /></Field>
        <Field id="tr-fac" label="Facilitador (opcional)"><Input id="tr-fac" value={f.facilitator} onChange={(e) => setF({ ...f, facilitator: e.target.value })} /></Field>
      </div>
      <Field id="tr-acta" label="Referencia del acta (opcional)" hint="Número o ubicación del acta firmada."><Input id="tr-acta" value={f.actaReference} onChange={(e) => setF({ ...f, actaReference: e.target.value })} /></Field>
      {feedback}
      <Button type="submit" disabled={busy || f.title.trim().length < 3}>Registrar capacitación</Button>
    </form>
  );
}

export function GenerateSepButton({ schoolId, month, label }: { schoolId: string; month: string; label: string }) {
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/sep`);
  return (
    <span className="inline-flex flex-col gap-1">
      <Button type="button" size="sm" disabled={busy} onClick={() => submit({ month }, () => "Carpeta generada.")}>{busy ? "Generando…" : label}</Button>
      {feedback}
    </span>
  );
}

/* ------------------------------------------------------------------ tamizaje */

interface CourseRow { courseLabel: string; cycle: SchoolCycle; respondents: number; completeMentalHealth: number; vulnerable: number; symptomaticButContent: number; troubled: number; internalizingFlags: number }
const emptyRow = (): CourseRow => ({ courseLabel: "", cycle: "BASICA_2", respondents: 0, completeMentalHealth: 0, vulnerable: 0, symptomaticButContent: 0, troubled: 0, internalizingFlags: 0 });

/** Carga del tamizaje por curso (equipo Koinonos). */
export function ScreeningEntryForm({ schoolId, defaultYear }: { schoolId: string; defaultYear: number }) {
  const [year, setYear] = useState(defaultYear);
  const [cut, setCut] = useState<1 | 2>(1);
  const [rows, setRows] = useState<CourseRow[]>([emptyRow()]);
  const { busy, submit, feedback } = useSubmit(`${base(schoolId)}/tamizaje`);
  const set = (i: number, patch: Partial<CourseRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  const cols: [keyof CourseRow, string][] = [
    ["respondents", "Respondentes"], ["completeMentalHealth", "Salud mental completa"], ["vulnerable", "Vulnerables"],
    ["symptomaticButContent", "Sintomáticos satisfechos"], ["troubled", "Complicados"], ["internalizingFlags", "Alertas internalizantes"],
  ];
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ year, cut, courses: rows }, (r) => `Tamizaje guardado: ${String(r.courses)} cursos.`)) setRows([emptyRow()]);
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="sc-year" label="Año"><Input id="sc-year" type="number" min={2024} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} /></Field>
        <Field id="sc-cut" label="Corte">
          <Select id="sc-cut" value={cut} onChange={(e) => setCut(Number(e.target.value) as 1 | 2)}><option value={1}>Primer corte</option><option value={2}>Segundo corte</option></Select>
        </Field>
      </div>
      {rows.map((r, i) => {
        const sum = r.completeMentalHealth + r.vulnerable + r.symptomaticButContent + r.troubled;
        return (
          <fieldset key={i} className="rounded-[0.625rem] border border-koinonos-border p-3">
            <legend className="px-1 font-semibold">Curso {i + 1}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field id={`sc-c-${i}`} label="Curso">
                <Input id={`sc-c-${i}`} required value={r.courseLabel} onChange={(e) => set(i, { courseLabel: e.target.value, cycle: cycleFromCourse(e.target.value) ?? r.cycle })} />
              </Field>
              <Field id={`sc-cy-${i}`} label="Ciclo">
                <Select id={`sc-cy-${i}`} value={r.cycle} onChange={(e) => set(i, { cycle: e.target.value as SchoolCycle })}>
                  {cycles.map((c) => <option key={c} value={c}>{cycleLabel[c]}</option>)}
                </Select>
              </Field>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {cols.map(([k, label]) => (
                <Field key={k} id={`sc-${k}-${i}`} label={label}>
                  <Input id={`sc-${k}-${i}`} type="number" min={0} value={r[k] as number} onChange={(e) => set(i, { [k]: num(e.target.value) } as Partial<CourseRow>)} />
                </Field>
              ))}
            </div>
            {sum !== r.respondents && <p className="mt-2 text-sm font-semibold text-light-red">Los cuatro grupos suman {sum}; deben sumar {r.respondents}.</p>}
            {rows.length > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Quitar curso</Button>}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" onClick={() => setRows([...rows, emptyRow()])}>Agregar curso</Button>
        <Button type="submit" disabled={busy}>{busy ? "Guardando…" : "Guardar tamizaje"}</Button>
      </div>
      {feedback}
    </form>
  );
}
