"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { cn } from "@/shared/lib/cn";

function Toggle({ id, label, value, onChange }: { id: string; label: string; value: boolean | null; onChange: (v: boolean) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 font-semibold">{label}</legend>
      <div className="flex gap-2">
        {[true, false].map((v) => (
          <label key={String(v)} className={cn("k-btn k-btn-ghost flex-1 cursor-pointer", value === v && "border-koinonos-secondary bg-koinonos-tint-secondary")}>
            <input type="radio" name={id} className="sr-only" checked={value === v} onChange={() => onChange(v)} />
            {v ? "Sí" : "No"}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Check-in diario de hábitos MEV (SMILES y sueño). */
export function HabitForm({ patientId, today }: { patientId: string; today: string }) {
  const router = useRouter();
  const [logDate, setLogDate] = useState(today);
  const [sleep, setSleep] = useState("");
  const [sun, setSun] = useState<boolean | null>(null);
  const [screens, setScreens] = useState<boolean | null>(null);
  const [veg, setVeg] = useState("");
  const [leg, setLeg] = useState("");
  const [move, setMove] = useState("");
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/habits", {
        body: {
          patientId,
          checkIn: { logDate, sleepHours: num(sleep), morningSunlight: sun, screensCutoff: screens, vegetableServings: num(veg), legumeServings: num(leg), movementMinutes: num(move) },
        },
      });
      setMsg({ tone: "success", text: "¡Registrado! Tu médico MEV lo verá en tu ficha." });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <Field id="logDate" label="Día"><Input id="logDate" type="date" max={today} value={logDate} onChange={(e) => setLogDate(e.target.value)} /></Field>
      <Field id="sleep" label="Horas de sueño anoche"><Input id="sleep" inputMode="decimal" placeholder="Ej.: 7,5" value={sleep} onChange={(e) => setSleep(e.target.value)} /></Field>
      <Toggle id="sun" label="¿Recibiste luz solar en la mañana?" value={sun} onChange={setSun} />
      <Toggle id="screens" label="¿Apagaste pantallas 1 hora antes de dormir?" value={screens} onChange={setScreens} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="veg" label="Porciones de verduras"><Input id="veg" inputMode="numeric" value={veg} onChange={(e) => setVeg(e.target.value)} /></Field>
        <Field id="leg" label="Porciones de legumbres"><Input id="leg" inputMode="numeric" value={leg} onChange={(e) => setLeg(e.target.value)} /></Field>
        <Field id="move" label="Minutos de movimiento"><Input id="move" inputMode="numeric" value={move} onChange={(e) => setMove(e.target.value)} /></Field>
      </div>
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" block size="lg" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</Button>
    </form>
  );
}
