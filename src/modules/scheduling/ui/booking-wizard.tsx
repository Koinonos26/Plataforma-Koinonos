"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ChoiceGroup, Field, Select } from "@/shared/ui/form";

interface Options {
  plans: { planId: string; planCode: string; endsAt: string | null; credits: { kind: string; left: number }[] }[];
  ringFence: { id: string; month: string; partition: string }[];
  practitioners: { id: string; displayName: string; profession: string; specialties: string[]; rnpi: string | null }[];
  isMinor: boolean;
}
interface Slot { startsAt: string; endsAt: string; modality: "ONLINE" | "FLEX_BOX_SANTIAGO" | "ON_SITE" | "SMA_GROUP" }

const kindText: Record<string, string> = {
  EXPLORATORY: "Sesión exploratoria", PSYCHOTHERAPY: "Psicoterapia", COUPLE_THERAPY: "Terapia de pareja", PSYCHOMETRY: "Evaluación psicométrica",
  PSYCHIATRY: "Psiquiatría", PSYCHIATRY_IJ: "Psiquiatría infanto-juvenil", MEV_INDIVIDUAL: "Medicina del estilo de vida",
};
const modalityText = { ONLINE: "En línea", FLEX_BOX_SANTIAGO: "Flex-Box Santiago", ON_SITE: "Presencial", SMA_GROUP: "Grupal" } as const;
const fmt = (d: string) => new Date(d).toLocaleString("es-CL", { timeZone: "America/Santiago", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const day = (d: string) => new Date(d).toLocaleDateString("es-CL", { timeZone: "America/Santiago", weekday: "long", day: "numeric", month: "long" });

/** Reserva en tres pasos: tipo de atención (según créditos del plan), profesional y hora. */
export function BookingWizard({ patientId, options }: { patientId: string; options: Options }) {
  const router = useRouter();
  const kinds = useMemo(() => {
    const m = new Map<string, { planId: string; left: number }>();
    for (const p of options.plans) for (const c of p.credits) {
      if (c.kind === "MEV_GROUP_SMA" || c.left <= 0) continue;
      if (!m.has(c.kind)) m.set(c.kind, { planId: p.planId, left: c.left });
    }
    return [...m.entries()].map(([kind, v]) => ({ kind, ...v }));
  }, [options.plans]);
  const [kind, setKind] = useState<string | undefined>(kinds[0]?.kind);
  const [practitionerId, setPractitionerId] = useState("");
  // Las horas y la hora elegida quedan ligadas a la combinación atención + profesional:
  // al cambiar cualquiera de las dos, dejan de mostrarse sin tener que borrarlas.
  const query = kind && practitionerId ? `${kind}|${practitionerId}` : "";
  const [fetched, setFetched] = useState<{ query: string; slots: Slot[] } | null>(null);
  const [picked, setPicked] = useState<{ query: string; slot: Slot } | null>(null);
  const [reload, setReload] = useState(0);
  const slots = fetched && fetched.query === query ? fetched.slots : null;
  const slot = picked && picked.query === query ? picked.slot : null;
  const setSlot = (s: Slot | null) => setPicked(s ? { query, slot: s } : null);
  const [ring, setRing] = useState(options.ringFence[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  useEffect(() => {
    if (!kind || !practitionerId) return;
    let live = true;
    const key = `${kind}|${practitionerId}`;
    const q = new URLSearchParams({ patientId, practitionerId, kind });
    api<{ slots: Slot[] }>(`/api/agenda/horas?${q}`)
      .then((r) => { if (live) setFetched({ query: key, slots: r.slots }); })
      .catch((e) => { if (live) setMsg({ tone: "danger", text: messageFor(e) }); });
    return () => { live = false; };
  }, [kind, practitionerId, patientId, reload]);

  if (kinds.length === 0) {
    return <Alert tone="info">No tienes sesiones individuales disponibles. Revisa tus planes en la sección Planes.</Alert>;
  }
  const chosen = kinds.find((k) => k.kind === kind);
  const byDay = new Map<string, Slot[]>();
  for (const s of slots ?? []) byDay.set(day(s.startsAt), [...(byDay.get(day(s.startsAt)) ?? []), s]);
  const ringNeeded = kind === "PSYCHIATRY_IJ";

  async function book() {
    if (!slot || !chosen || !kind) return;
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/agenda/reservar", {
        body: { patientId, booking: { planId: chosen.planId, practitionerId, kind, modality: slot.modality, startsAt: slot.startsAt, ringBookingId: ringNeeded ? ring || undefined : undefined } },
      });
      setMsg({ tone: "success", text: `Listo: reservaste ${kindText[kind]} el ${fmt(slot.startsAt)}. Te recordaremos 48 y 2 horas antes.` });
      setSlot(null);
      setReload((n) => n + 1);
      router.refresh();
    } catch (e) {
      setMsg({ tone: "danger", text: messageFor(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <ChoiceGroup name="kind" legend="1. ¿Qué atención quieres reservar?" value={kind} onChange={(v) => { setKind(v); setPractitionerId(""); }}
        options={kinds.map((k) => ({ value: k.kind, label: `${kindText[k.kind] ?? k.kind} · te quedan ${k.left}` }))} />
      <Field id="bk-pr" label="2. Profesional">
        <Select id="bk-pr" value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
          <option value="">Elige un profesional</option>
          {options.practitioners.map((p) => <option key={p.id} value={p.id}>{p.displayName} · {p.profession}{p.rnpi ? ` · RNPI ${p.rnpi}` : ""}</option>)}
        </Select>
      </Field>
      {ringNeeded && (
        options.ringFence.length === 0
          ? <Alert tone="warning">Psiquiatría infanto-juvenil se agenda con un cupo mensual asignado por el equipo. Tu psicólogo tratante o el colegio solicitan el cupo.</Alert>
          : (
            <Field id="bk-ring" label="Cupo asignado">
              <Select id="bk-ring" value={ring} onChange={(e) => setRing(e.target.value)}>
                {options.ringFence.map((r) => <option key={r.id} value={r.id}>Cupo de {r.month}</option>)}
              </Select>
            </Field>
          )
      )}
      {practitionerId && (
        <fieldset>
          <legend className="font-display text-lg font-bold">3. Elige la hora</legend>
          {slots === null ? <p role="status">Buscando horas…</p> : slots.length === 0 ? <p>No hay horas libres en los próximos 30 días con este profesional.</p> : (
            <div className="mt-2 space-y-3">
              {[...byDay.entries()].map(([d, list]) => (
                <div key={d}>
                  <p className="font-semibold first-letter:uppercase">{d}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {list.map((s) => {
                      const on = slot?.startsAt === s.startsAt && slot.modality === s.modality;
                      return (
                        <button key={`${s.startsAt}-${s.modality}`} type="button" aria-pressed={on} onClick={() => setSlot(s)}
                          className={`min-h-11 rounded-[0.625rem] border px-3 ${on ? "border-koinonos-secondary bg-koinonos-tint-secondary font-semibold" : "border-koinonos-border bg-white"}`}>
                          {new Date(s.startsAt).toLocaleTimeString("es-CL", { timeZone: "America/Santiago", hour: "2-digit", minute: "2-digit" })} · {modalityText[s.modality]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      {slot && (
        <div className="space-y-2 rounded-[0.625rem] border border-koinonos-border bg-white p-4">
          <p>Vas a reservar <strong>{kindText[kind!]}</strong> el <strong>{fmt(slot.startsAt)}</strong> ({modalityText[slot.modality]}).</p>
          <p className="text-sm">Si cancelas con menos de 24 horas de anticipación, la sesión se descuenta de tu plan.</p>
          <Button onClick={book} disabled={busy || (ringNeeded && !ring)}>{busy ? "Reservando…" : "Confirmar reserva"}</Button>
        </div>
      )}
    </div>
  );
}
