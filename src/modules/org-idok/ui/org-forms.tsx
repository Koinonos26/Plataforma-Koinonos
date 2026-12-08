"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import { area, useSubmit } from "@/shared/ui/use-submit";

const base = "/api/institucional/organizaciones/campanas";

export function CreateCampaignForm({ clients }: { clients: { id: string; name: string }[] }) {
  const router = useRouter();
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [opensOn, setOpensOn] = useState("");
  const [closesOn, setClosesOn] = useState("");
  const [pastoral, setPastoral] = useState(false);
  const [units, setUnits] = useState("");
  const { busy, submit, feedback } = useSubmit(base);
  const list = units.split("\n").map((u) => u.trim()).filter(Boolean);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await submit({ clientId, title, opensOn, closesOn, includesPastoral: pastoral, units: list }, () => "Campaña creada.");
      if (r?.campaignId) router.push(`/institucional/organizaciones/campanas/${String(r.campaignId)}`);
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="c-client" label="Organización cliente">
          <Select id="c-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field id="c-title" label="Título"><Input id="c-title" required minLength={3} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Clima organizacional 2027" /></Field>
        <Field id="c-open" label="Abre"><Input id="c-open" type="date" required value={opensOn} onChange={(e) => setOpensOn(e.target.value)} /></Field>
        <Field id="c-close" label="Cierra"><Input id="c-close" type="date" required value={closesOn} onChange={(e) => setClosesOn(e.target.value)} /></Field>
      </div>
      <Field id="c-units" label="Unidades (una por línea)" hint="Áreas, sedes o Campos. Las que no alcancen 5 respuestas se informan fusionadas.">
        <textarea id="c-units" className={area} rows={5} value={units} onChange={(e) => setUnits(e.target.value)} />
      </Field>
      <Check id="c-pastoral" label="Incluir la rama pastoral (pastores y esposas de pastores)" checked={pastoral} onChange={setPastoral} />
      {feedback}
      <Button type="submit" disabled={busy || !clientId || list.length === 0}>{busy ? "Creando…" : "Crear campaña"}</Button>
    </form>
  );
}

export function RotateTokenButton({ campaignId }: { campaignId: string }) {
  const { busy, submit, feedback } = useSubmit(`${base}/${campaignId}/token`);
  return (
    <div className="space-y-2">
      <Button variant="ghost" disabled={busy} onClick={() => submit({}, () => "Se generó un nuevo QR. El afiche anterior dejó de funcionar.")}>
        Reemplazar QR
      </Button>
      {feedback}
    </div>
  );
}

export function UnitMergeForm({ campaignId, units }: { campaignId: string; units: { id: string; label: string; mergeIntoUnitId: string | null }[] }) {
  const [unitId, setUnitId] = useState(units[0]?.id ?? "");
  const current = units.find((u) => u.id === unitId);
  const [into, setInto] = useState(current?.mergeIntoUnitId ?? "");
  const { busy, submit, feedback } = useSubmit(`${base}/${campaignId}/fusion`);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ unitId, intoUnitId: into || null }, () => "Fusión guardada."); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="m-unit" label="Si esta unidad tiene menos de 5 respuestas">
          <Select id="m-unit" value={unitId} onChange={(e) => { setUnitId(e.target.value); setInto(units.find((u) => u.id === e.target.value)?.mergeIntoUnitId ?? ""); }}>
            {units.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </Select>
        </Field>
        <Field id="m-into" label="informarla junto con">
          <Select id="m-into" value={into} onChange={(e) => setInto(e.target.value)}>
            <option value="">Otras unidades (fusionadas)</option>
            {units.filter((u) => u.id !== unitId).map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </Select>
        </Field>
      </div>
      {feedback}
      <Button type="submit" variant="ghost" disabled={busy || !unitId}>Guardar fusión</Button>
    </form>
  );
}
