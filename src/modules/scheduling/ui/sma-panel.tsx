"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { NoteEditor } from "@/modules/clinical/ui/note-editor";

interface PanelPatient {
  patientId: string;
  appointmentId: string | null;
  name: string;
  age: number;
  attended: boolean | null;
  turnStartedAt: string | null;
  turnEndedAt: string | null;
  turnRemainingSeconds: number | null;
  noteStatus: "NONE" | "DRAFT" | "SIGNED";
  noteId: string | null;
  diagnoses: { code: string; label: string }[];
  openAlerts: number;
  lastHabits: { date: string; sleepHours: number | null; movementMinutes: number | null; vegetableServings: number | null } | null;
  lastPhq9: number | null;
}

interface RoomState {
  id: string;
  startsAt: string;
  durationMin: number;
  topic: string | null;
  closedAt: string | null;
  minutesPerPatient: number;
  viability: "OK" | "BELOW_MIN" | "FULL";
  minPatients: number;
  participants: PanelPatient[];
}

const mmss = (s: number) => `${s < 0 ? "−" : ""}${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, "0")}`;

/**
 * Panel lateral de la SMA: ficha resumida de cada paciente, turno de 4 minutos
 * con cronómetro, asistencia, evolución individual y cierre con boletas.
 */
export function SmaPanel({ smaId, initial }: { smaId: string; initial: RoomState }) {
  const [state, setState] = useState<RoomState>(initial);
  const [selected, setSelected] = useState<string | null>(initial.participants[0]?.patientId ?? null);
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      setState(await api<RoomState>(`/api/clinico/sma/${smaId}`));
      setTick(0);
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
    }
  }, [smaId]);

  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    const r = setInterval(reload, 20_000);
    return () => { clearInterval(t); clearInterval(r); };
  }, [reload]);

  async function turn(patientId: string, action: "START" | "END" | "PRESENT" | "ABSENT") {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/clinico/sma/${smaId}`, { body: { action: "turn", turn: { patientId, action } } });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ completed: number; noShows: number; boletas: number }>(`/api/clinico/sma/${smaId}`, { body: { action: "close" } });
      setMsg({ tone: "success", text: `SMA cerrada: ${r.completed} atenciones realizadas, ${r.noShows} inasistencias y ${r.boletas} boletas exentas en cola de emisión.` });
      await reload();
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
    } finally {
      setBusy(false);
    }
  }

  const p = state.participants.find((x) => x.patientId === selected) ?? null;
  const live = (x: PanelPatient) => (x.turnRemainingSeconds === null ? null : x.turnRemainingSeconds - tick);
  const pendingAttendance = state.participants.filter((x) => x.attended === null).length;
  const pendingNotes = state.participants.filter((x) => x.attended && x.noteStatus !== "SIGNED").length;

  return (
    <aside aria-label="Panel de la consulta grupal" className="space-y-4">
      <div className="rounded-[0.625rem] border border-koinonos-border bg-white p-3">
        <p className="font-semibold">{state.topic ?? "Consulta grupal MEV"}</p>
        <p className="text-sm">{state.participants.length} inscritos · turno de {state.minutesPerPatient} min por persona</p>
        {state.viability === "BELOW_MIN" && <p className="mt-1 text-sm font-semibold">Bajo el mínimo de {state.minPatients} pacientes.</p>}
      </div>

      <ul className="space-y-2">
        {state.participants.map((x) => {
          const r = live(x);
          return (
            <li key={x.patientId}>
              <button type="button" onClick={() => setSelected(x.patientId)} aria-pressed={selected === x.patientId}
                className={`w-full rounded-[0.625rem] border p-2 text-left ${selected === x.patientId ? "border-koinonos-secondary bg-koinonos-tint-secondary" : "border-koinonos-border bg-white"}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{x.name}</span>
                  {x.openAlerts > 0 && <Badge className="bg-[#fdecea] text-light-red">Alerta</Badge>}
                  {x.attended === false && <Badge>Ausente</Badge>}
                  {x.noteStatus === "SIGNED" && <Badge>Evolución firmada</Badge>}
                  {r !== null && <Badge className={r < 0 ? "bg-[#fdecea] text-light-red" : "bg-koinonos-tint-accent"} aria-live="off">{mmss(r)}</Badge>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {p && (
        <section aria-labelledby="sma-p-title" className="space-y-3 rounded-[0.625rem] border border-koinonos-border bg-white p-3">
          <h2 id="sma-p-title" className="font-display text-lg font-bold">{p.name}, {p.age} años</h2>
          <dl className="space-y-1 text-sm">
            <div><dt className="inline font-semibold">Diagnósticos: </dt><dd className="inline">{p.diagnoses.length ? p.diagnoses.map((d) => `${d.code} ${d.label}`).join("; ") : "sin registro"}</dd></div>
            <div><dt className="inline font-semibold">Último PHQ-9: </dt><dd className="inline">{p.lastPhq9 ?? "sin dato"}</dd></div>
            <div>
              <dt className="inline font-semibold">Bitácora ({p.lastHabits?.date ?? "sin registro"}): </dt>
              <dd className="inline">{p.lastHabits ? `sueño ${p.lastHabits.sleepHours ?? "—"} h, movimiento ${p.lastHabits.movementMinutes ?? "—"} min, verduras ${p.lastHabits.vegetableServings ?? "—"}` : "—"}</dd>
            </div>
          </dl>
          <Link className="text-sm font-semibold underline" href={`/clinico/pacientes/${p.patientId}` as "/clinico"} target="_blank">Abrir ficha completa</Link>
          {!state.closedAt && (
            <div className="flex flex-wrap gap-2">
              {!p.turnStartedAt && <Button size="sm" disabled={busy} onClick={() => turn(p.patientId, "START")}>Iniciar turno</Button>}
              {p.turnStartedAt && !p.turnEndedAt && <Button size="sm" disabled={busy} onClick={() => turn(p.patientId, "END")}>Terminar turno</Button>}
              {p.attended !== true && <Button size="sm" variant="ghost" disabled={busy} onClick={() => turn(p.patientId, "PRESENT")}>Presente</Button>}
              {p.attended !== false && <Button size="sm" variant="ghost" disabled={busy} onClick={() => turn(p.patientId, "ABSENT")}>Ausente</Button>}
            </div>
          )}
          {p.attended !== false && p.noteStatus === "NONE" && p.appointmentId && (
            <NoteEditor key={p.patientId} patientId={p.patientId} appointmentId={p.appointmentId} formats={["SMA_INDIVIDUAL"]} compact onSaved={reload} />
          )}
          {p.noteStatus === "DRAFT" && <p className="text-sm">Tiene un borrador guardado: complétalo y firma desde la ficha.</p>}
        </section>
      )}

      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      {!state.closedAt && (
        <div className="space-y-2 rounded-[0.625rem] border border-koinonos-border bg-white p-3">
          <p className="text-sm">
            Para cerrar: asistencia de todos ({pendingAttendance} pendiente{pendingAttendance === 1 ? "" : "s"}) y evolución firmada de cada asistente ({pendingNotes} pendiente{pendingNotes === 1 ? "" : "s"}).
          </p>
          <Button block disabled={busy || pendingAttendance > 0 || pendingNotes > 0} onClick={close}>Cerrar SMA y emitir boletas</Button>
        </div>
      )}
      {state.closedAt && <Alert tone="success" title="SMA cerrada" />}
    </aside>
  );
}
