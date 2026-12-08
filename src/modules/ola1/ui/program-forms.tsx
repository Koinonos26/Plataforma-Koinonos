"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import { area, useSubmit } from "@/shared/ui/use-submit";
import { clp } from "@/shared/lib/format";
import { craftPriceLabel, craftRelationLabel, craftRelations, crisisEventLabel, crisisEvents, crisisKindLabel, crisisKinds, customReasonLabel, customReasons, modalityLabel, rtwKindLabel, type CraftPriceCode, type CrisisKind, type RtwKind } from "../domain/programs";
import { ola1 } from "@/config/koinonos.config";

const clin = "/api/clinico/programas";
const inst = "/api/institucional/organizaciones";

/* ---------------------------------------------------------------- CRAFT */

export function CraftGroupForm() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [startsOn, setStartsOn] = useState("");
  const [sessions, setSessions] = useState<number>(ola1.craft.sessionsPlanned);
  const [capacity, setCapacity] = useState(10);
  const [modality, setModality] = useState<keyof typeof modalityLabel>("ONLINE");
  const { busy, submit, feedback } = useSubmit(`${clin}/craft`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await submit({ title, startsOn, sessionsPlanned: sessions, capacity, modality }, () => "Grupo creado.");
      if (r?.id) router.push(`/clinico/programas/craft/${String(r.id)}`);
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="cg-title" label="Nombre del grupo"><Input id="cg-title" required minLength={3} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="CRAFT Familias · Otoño 2027" /></Field>
        <Field id="cg-start" label="Primera sesión"><Input id="cg-start" type="date" required value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></Field>
        <Field id="cg-sessions" label="Sesiones"><Input id="cg-sessions" type="number" min={4} max={24} value={sessions} onChange={(e) => setSessions(Number(e.target.value))} /></Field>
        <Field id="cg-cap" label="Cupo (máximo 14)"><Input id="cg-cap" type="number" min={4} max={14} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} /></Field>
        <Field id="cg-mod" label="Modalidad">
          <Select id="cg-mod" value={modality} onChange={(e) => setModality(e.target.value as keyof typeof modalityLabel)}>
            {Object.entries(modalityLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      {feedback}
      <Button type="submit" disabled={busy}>{busy ? "Creando…" : "Crear grupo"}</Button>
    </form>
  );
}

export function CraftSessionForm({ groupId, sessions, participants, nextSession }: {
  groupId: string; sessions: number; participants: { id: string; name: string }[]; nextSession: number;
}) {
  const [session, setSession] = useState(Math.min(nextSession, sessions));
  const [present, setPresent] = useState<Set<string>>(new Set(participants.map((p) => p.id)));
  const { busy, submit, feedback } = useSubmit(`${clin}/craft/${groupId}/sesiones`);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ session, present: [...present] }, (r) => `Asistencia registrada (${String(r.recorded)} personas).`); }}>
      <Field id="cs-n" label="Sesión N°"><Input id="cs-n" type="number" min={1} max={sessions} value={session} onChange={(e) => setSession(Number(e.target.value))} /></Field>
      <fieldset>
        <legend className="font-semibold">Asistieron</legend>
        {participants.map((p) => (
          <Check key={p.id} id={`cs-${p.id}`} label={p.name} checked={present.has(p.id)}
            onChange={(v) => setPresent((s) => { const n = new Set(s); if (v) n.add(p.id); else n.delete(p.id); return n; })} />
        ))}
      </fieldset>
      {feedback}
      <Button type="submit" disabled={busy || participants.length === 0}>Guardar asistencia</Button>
    </form>
  );
}

export function CraftEnrollmentForm({ enrollmentId, status, engagedOn }: { enrollmentId: string; status: string; engagedOn: string | null }) {
  const [st, setSt] = useState(status);
  const [engaged, setEngaged] = useState(engagedOn ?? "");
  const { busy, submit, feedback } = useSubmit(`${clin}/craft/inscripciones/${enrollmentId}`);
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void submit({ status: st, engagedOn: engaged || null }, () => "Guardado."); }}>
      <Field id={`ce-st-${enrollmentId}`} label="Estado">
        <Select id={`ce-st-${enrollmentId}`} value={st} onChange={(e) => setSt(e.target.value)}>
          <option value="ACTIVE">Activa</option><option value="COMPLETED">Completó</option><option value="WITHDRAWN">Se retiró</option>
        </Select>
      </Field>
      <Field id={`ce-en-${enrollmentId}`} label="El ser querido inició tratamiento el"><Input id={`ce-en-${enrollmentId}`} type="date" value={engaged} onChange={(e) => setEngaged(e.target.value)} /></Field>
      <Button type="submit" size="sm" variant="ghost" disabled={busy}>Guardar</Button>
      {feedback}
    </form>
  );
}

export function CraftEnrollForm({ groupId, patients, s6Patients }: {
  groupId: string; patients: { id: string; name: string }[]; s6Patients: { id: string; name: string }[];
}) {
  const [patientId, setPatient] = useState(patients[0]?.id ?? "");
  const [relation, setRelation] = useState<(typeof craftRelations)[number]>("MADRE_PADRE");
  const [s6PatientId, setS6] = useState("");
  const { busy, submit, feedback } = useSubmit(`${clin}/craft/${groupId}/inscribir`);
  const price = ola1.craft.prices[s6PatientId ? "CRAFT_S6_PREFERENTE" : "CRAFT_GENERAL"];
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      void submit({ patientId, relation, s6PatientId: s6PatientId || null },
        (r) => `Inscripción registrada: ${craftPriceLabel[r.priceCode as CraftPriceCode] ?? ""}. El plan de cobro aparece en el portal de la familia.`);
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="ce-p" label="Familiar (paciente con consentimiento)">
          <Select id="ce-p" value={patientId} onChange={(e) => setPatient(e.target.value)}>
            {patients.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field id="ce-r" label="Relación con el ser querido">
          <Select id="ce-r" value={relation} onChange={(e) => setRelation(e.target.value as (typeof craftRelations)[number])}>
            {craftRelations.map((r) => <option key={r} value={r}>{craftRelationLabel[r]}</option>)}
          </Select>
        </Field>
        <Field id="ce-s6" label="Vínculo con paciente del Plan S6 Libertad" hint="Solo pacientes con S6 activo de tu cartera.">
          <Select id="ce-s6" value={s6PatientId} onChange={(e) => setS6(e.target.value)}>
            <option value="">Sin vínculo S6 (tarifa general)</option>
            {s6Patients.filter((p) => p.id !== patientId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
      <p className="text-sm">Tarifa: <strong>{clp(price.totalClp)}</strong> en {price.installments} cuotas de {clp(price.installmentClp)} ({ola1.craft.sessionsPlanned} sesiones de {ola1.craft.sessionMinutes} minutos).</p>
      {feedback}
      <Button type="submit" disabled={busy || !patientId}>{busy ? "Inscribiendo…" : "Inscribir"}</Button>
    </form>
  );
}

export function CraftS6LinkForm({ enrollmentId, linked, s6Patients, locked }: {
  enrollmentId: string; linked: boolean; s6Patients: { id: string; name: string }[]; locked: boolean;
}) {
  const [s6PatientId, setS6] = useState("");
  const { busy, submit, feedback } = useSubmit(`${clin}/craft/inscripciones/${enrollmentId}/vinculo-s6`);
  if (locked) return null;
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => {
      e.preventDefault();
      void submit({ s6PatientId: linked ? null : s6PatientId || null }, (r) => `Tarifa actualizada: ${craftPriceLabel[r.priceCode as CraftPriceCode] ?? ""}.`);
    }}>
      {!linked && (
        <Field id={`s6-${enrollmentId}`} label="Vincular con paciente S6">
          <Select id={`s6-${enrollmentId}`} value={s6PatientId} onChange={(e) => setS6(e.target.value)}>
            <option value="">Elige un paciente</option>
            {s6Patients.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      )}
      <Button type="submit" size="sm" variant="ghost" disabled={busy || (!linked && !s6PatientId)}>{linked ? "Quitar vínculo S6" : "Aplicar tarifa preferente"}</Button>
      {feedback}
    </form>
  );
}

export function CraftJoinForm({ patientId, groups }: { patientId: string; groups: { id: string; title: string; seatsLeft: number }[] }) {
  const available = groups.filter((g) => g.seatsLeft > 0);
  const [groupId, setGroupId] = useState(available[0]?.id ?? "");
  const [relation, setRelation] = useState<(typeof craftRelations)[number]>("PAREJA");
  const { busy, submit, feedback } = useSubmit("/api/portal/craft");
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ groupId, patientId, relation }, () => "Te inscribiste. Tu facilitador o facilitadora te contactará antes de la primera sesión."); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="cj-g" label="Grupo">
          <Select id="cj-g" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            {available.map((g) => <option key={g.id} value={g.id}>{g.title} ({g.seatsLeft} cupos)</option>)}
          </Select>
        </Field>
        <Field id="cj-r" label="¿Qué relación tienes con tu ser querido?">
          <Select id="cj-r" value={relation} onChange={(e) => setRelation(e.target.value as (typeof craftRelations)[number])}>
            {craftRelations.map((r) => <option key={r} value={r}>{craftRelationLabel[r]}</option>)}
          </Select>
        </Field>
      </div>
      {feedback}
      <Button type="submit" disabled={busy || !groupId}>{busy ? "Inscribiendo…" : "Inscribirme"}</Button>
    </form>
  );
}

/* --------------------------------------------------- Retorno al Trabajo */

export function RtwCaseForm({ patients, employers }: { patients: { id: string; fullName: string }[]; employers: { id: string; name: string }[] }) {
  const router = useRouter();
  const [patientId, setPatientId] = useState(patients[0]?.id ?? "");
  const [employerOrgId, setEmployer] = useState("");
  const [startedOn, setStartedOn] = useState("");
  const { busy, submit, feedback } = useSubmit(`${clin}/rtw`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await submit({ patientId, employerOrgId: employerOrgId || null, startedOn }, () => "Caso abierto con su calendario de 8 semanas.");
      if (r?.id) router.push(`/clinico/programas/rtw/${String(r.id)}`);
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="rw-p" label="Paciente">
          <Select id="rw-p" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            {patients.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </Select>
        </Field>
        <Field id="rw-e" label="Empleador (opcional)">
          <Select id="rw-e" value={employerOrgId} onChange={(e) => setEmployer(e.target.value)}>
            <option value="">Particular / sin convenio</option>
            {employers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
        <Field id="rw-s" label="Inicio"><Input id="rw-s" type="date" required value={startedOn} onChange={(e) => setStartedOn(e.target.value)} /></Field>
      </div>
      <p className="text-sm">Valor por caso: {clp(585_000)}. Incluye evaluación de preparación, 6 psicoterapias, 2 tripartitas y seguimiento a 30 y 60 días.</p>
      {feedback}
      <Button type="submit" disabled={busy || !patientId || !startedOn}>Abrir caso</Button>
    </form>
  );
}

export function RtwMilestoneForm({ caseId, kind, seq }: { caseId: string; kind: RtwKind; seq: number }) {
  const [appointmentId, setAppt] = useState("");
  const { busy, submit, feedback } = useSubmit(`${clin}/rtw/${caseId}/hitos`);
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void submit({ kind, seq, appointmentId: appointmentId || null }, () => `${rtwKindLabel[kind]} registrada.`); }}>
      <Field id={`ms-${kind}-${seq}`} label="ID de la cita (opcional)"><Input id={`ms-${kind}-${seq}`} value={appointmentId} onChange={(e) => setAppt(e.target.value.trim())} placeholder="Vincula la cita realizada" /></Field>
      <Button type="submit" size="sm" disabled={busy}>Marcar realizado</Button>
      {feedback}
    </form>
  );
}

export function RtwConsentForm({ caseId, consent }: { caseId: string; consent: boolean }) {
  const [v, setV] = useState(consent);
  const { busy, submit, feedback } = useSubmit(`${clin}/rtw/${caseId}/consentimiento`);
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void submit({ consent: v }, () => "Consentimiento actualizado."); }}>
      <Check id="rw-consent" checked={v} onChange={setV}
        label="La persona autoriza que su empleador vea el avance del programa (fechas e hitos, sin contenido clínico) y participar en las sesiones tripartitas." />
      {feedback}
      <Button type="submit" size="sm" variant="ghost" disabled={busy}>Guardar</Button>
    </form>
  );
}

export function RtwCancelForm({ caseId }: { caseId: string }) {
  const [reason, setReason] = useState("");
  const { busy, submit, feedback } = useSubmit(`${clin}/rtw/${caseId}/cancelar`);
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void submit({ reason }, () => "Caso cancelado."); }}>
      <Field id="rw-cancel" label="Motivo de cancelación"><textarea id="rw-cancel" className={area} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {feedback}
      <Button type="submit" size="sm" variant="danger" disabled={busy || reason.trim().length < 3}>Cancelar caso</Button>
    </form>
  );
}

/* ------------------------------------------------------- Crisis y Duelo */

export function CrisisRequestForm({ orgs }: { orgs: { id: string; name: string }[] }) {
  const [organizationId, setOrg] = useState(orgs[0]?.id ?? "");
  const [kind, setKind] = useState<CrisisKind>("BRIEF_CONTAINMENT");
  const [customReason, setReason] = useState<(typeof customReasons)[number]>("MULTI_SEMANA");
  const [eventType, setEvent] = useState<(typeof crisisEvents)[number]>("FALLECIMIENTO");
  const [sites, setSites] = useState("");
  const [summary, setSummary] = useState("");
  const { busy, submit, feedback } = useSubmit(`${inst}/crisis`);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ organizationId, kind, customReason: kind === "CUSTOM_DEPLOYMENT" ? customReason : null, eventType,
        sites: sites.split(",").map((x) => x.trim()).filter(Boolean), summary },
        (r) => `Activación registrada. Plazo de primer contacto: ${new Date(String(r.slaDueAt)).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "medium", timeStyle: "short" })}. ${String(r.billingNote)}`)) setSummary("");
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="cr-org" label="Organización">
          <Select id="cr-org" value={organizationId} onChange={(e) => setOrg(e.target.value)}>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
        <Field id="cr-ev" label="Evento">
          <Select id="cr-ev" value={eventType} onChange={(e) => setEvent(e.target.value as (typeof crisisEvents)[number])}>
            {crisisEvents.map((k) => <option key={k} value={k}>{crisisEventLabel[k]}</option>)}
          </Select>
        </Field>
        <Field id="cr-kind" label="Tipo de respuesta">
          <Select id="cr-kind" value={kind} onChange={(e) => setKind(e.target.value as CrisisKind)}>
            {crisisKinds.map((k) => <option key={k} value={k}>{crisisKindLabel[k]}</option>)}
          </Select>
        </Field>
      </div>
      {kind === "CUSTOM_DEPLOYMENT" && (
        <Field id="cr-reason" label="Motivo del despliegue a medida">
          <Select id="cr-reason" value={customReason} onChange={(e) => setReason(e.target.value as (typeof customReasons)[number])}>
            {customReasons.map((k) => <option key={k} value={k}>{customReasonLabel[k]}</option>)}
          </Select>
        </Field>
      )}
      <p className="text-sm">
        Tarifas: con retainer, 2 contenciones acotadas incluidas por período y {ola1.crisisGrief.extraBriefWithRetainerUf} UF desde la tercera;
        sin retainer, {ola1.crisisGrief.briefOnDemandUf} UF; compleja o en dos o más sedes, {ola1.crisisGrief.complexDeploymentUfPerEvent} UF.
      </p>
      <Field id="cr-sites" label="Sedes afectadas (separadas por coma)"><Input id="cr-sites" value={sites} onChange={(e) => setSites(e.target.value)} /></Field>
      <Field id="cr-sum" label="Qué ocurrió" hint="Sin nombres ni RUT. Si hay riesgo vital inmediato, llama primero al 131 (SAMU) o al *4141.">
        <textarea id="cr-sum" className={area} rows={3} minLength={10} maxLength={1000} required value={summary} onChange={(e) => setSummary(e.target.value)} />
      </Field>
      {feedback}
      <Button type="submit" variant="cta" disabled={busy || summary.trim().length < 10}>{busy ? "Enviando…" : "Solicitar activación"}</Button>
    </form>
  );
}

export function RetainerForm({ orgs }: { orgs: { id: string; name: string }[] }) {
  const [organizationId, setOrg] = useState(orgs[0]?.id ?? "");
  const [validFrom, setFrom] = useState("");
  const [validUntil, setUntil] = useState("");
  const { busy, submit, feedback } = useSubmit(`${inst}/retainers`);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ organizationId, validFrom, validUntil }, () => "Retainer creado (25 UF, 2 contenciones incluidas)."); }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="rt-org" label="Organización"><Select id="rt-org" value={organizationId} onChange={(e) => setOrg(e.target.value)}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field id="rt-from" label="Desde"><Input id="rt-from" type="date" required value={validFrom} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="rt-until" label="Hasta"><Input id="rt-until" type="date" required value={validUntil} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      {feedback}
      <Button type="submit" variant="ghost" disabled={busy}>Crear retainer</Button>
    </form>
  );
}

export function ContractForm({ orgs, retainers, prices }: {
  orgs: { id: string; name: string }[]; retainers: { id: string; label: string; organizationId: string }[];
  prices: { planBase: number; combo: number; planBaseCuota: number; comboCuota: number };
}) {
  const [organizationId, setOrg] = useState(orgs[0]?.id ?? "");
  const [kind, setKind] = useState<"PLAN_BASE" | "COMBO">("PLAN_BASE");
  const [bag, setBag] = useState("");
  const [retainerId, setRetainer] = useState("");
  const [validFrom, setFrom] = useState("");
  const [validUntil, setUntil] = useState("");
  const { busy, submit, feedback } = useSubmit(`${inst}/contratos`);
  const mine = retainers.filter((r) => r.organizationId === organizationId);
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      void submit({ organizationId, kind, bagPublicNumber: bag ? Number(bag) : null, crisisRetainerId: retainerId || null, validFrom, validUntil }, () => "Contrato registrado.");
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="ct-org" label="Institución"><Select id="ct-org" value={organizationId} onChange={(e) => setOrg(e.target.value)}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        <Field id="ct-kind" label="Modalidad">
          <Select id="ct-kind" value={kind} onChange={(e) => setKind(e.target.value as "PLAN_BASE" | "COMBO")}>
            <option value="PLAN_BASE">Plan Base · {clp(prices.planBase)} ({clp(prices.planBaseCuota)}/mes)</option>
            <option value="COMBO">Combo integral · {clp(prices.combo)} ({clp(prices.comboCuota)}/mes)</option>
          </Select>
        </Field>
        <Field id="ct-bag" label="N° de bolsa institucional"><Input id="ct-bag" inputMode="numeric" value={bag} onChange={(e) => setBag(e.target.value.replace(/\D/g, ""))} /></Field>
        {kind === "COMBO" && (
          <Field id="ct-ret" label="Retainer de crisis">
            <Select id="ct-ret" value={retainerId} onChange={(e) => setRetainer(e.target.value)}>
              <option value="">Elige un retainer</option>
              {mine.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </Select>
          </Field>
        )}
        <Field id="ct-from" label="Desde"><Input id="ct-from" type="date" required value={validFrom} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="ct-until" label="Hasta"><Input id="ct-until" type="date" required value={validUntil} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      {feedback}
      <Button type="submit" variant="ghost" disabled={busy || (kind === "COMBO" && !retainerId)}>Registrar contrato</Button>
    </form>
  );
}
