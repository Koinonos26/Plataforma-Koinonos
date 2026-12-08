"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/shared/ui/button";
import { Field, Input, Select } from "@/shared/ui/form";
import { Alert } from "@/shared/ui/alert";
import { api, messageFor } from "@/shared/lib/api";
import { useSubmit } from "@/shared/ui/use-submit";
import { respondentLabel, type RespondentType } from "@/modules/org-idok/domain/idok";
import { audiencesByKind, bagKindLabel, bagKinds, bagServiceKinds, bagServiceLabel, unachCalaComposition, type BagKind, type BagServiceKind } from "../domain/bags";

const base = "/api/institucional/organizaciones/bolsas";

export function CreateBagForm({ clients }: { clients: { id: string; name: string }[] }) {
  const router = useRouter();
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [kind, setKind] = useState<BagKind>("PAE_PASTORAL");
  const [comp, setComp] = useState<Partial<Record<BagServiceKind, number>>>({ PSYCHOTHERAPY: 0 });
  const [validFrom, setFrom] = useState("");
  const [validUntil, setUntil] = useState("");
  const { busy, submit, feedback } = useSubmit(base);
  const total = Object.values(comp).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const composition = Object.fromEntries(Object.entries(comp).filter(([, v]) => (v ?? 0) > 0));
      const r = await submit({ clientId, kind, composition, validFrom, validUntil }, (x) => `Bolsa N° ${String(x.publicNumber)} creada.`);
      if (r?.publicNumber) router.push(`/institucional/organizaciones/bolsas/${String(r.publicNumber)}`);
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="b-client" label="Organización cliente">
          <Select id="b-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field id="b-kind" label="Tipo de bolsa">
          <Select id="b-kind" value={kind} onChange={(e) => setKind(e.target.value as BagKind)}>
            {bagKinds.map((k) => <option key={k} value={k}>{bagKindLabel[k]}</option>)}
          </Select>
        </Field>
        <Field id="b-from" label="Vigente desde"><Input id="b-from" type="date" required value={validFrom} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="b-until" label="Vigente hasta"><Input id="b-until" type="date" required value={validUntil} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      <fieldset className="space-y-2">
        <legend className="font-semibold">Créditos por prestación</legend>
        {kind === "INSTITUTIONAL" && (
          <Button type="button" variant="link" onClick={() => setComp(unachCalaComposition)}>Usar composición UnACh/CALA (120 + 12 + 10)</Button>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          {bagServiceKinds.map((k) => (
            <Field key={k} id={`b-${k}`} label={bagServiceLabel[k]}>
              <Input id={`b-${k}`} type="number" min={0} max={10000} inputMode="numeric" value={comp[k] ?? 0}
                onChange={(e) => setComp((c) => ({ ...c, [k]: Math.max(0, Number(e.target.value) || 0) }))} />
            </Field>
          ))}
        </div>
        <p className="text-sm">Total: {total} créditos</p>
      </fieldset>
      {feedback}
      <Button type="submit" disabled={busy || total === 0 || !clientId}>{busy ? "Creando…" : "Crear bolsa"}</Button>
    </form>
  );
}

/** Emite códigos y los muestra una sola vez para copiarlos o descargarlos. */
export function IssueCodesForm({ publicNumber, kind }: { publicNumber: number; kind: BagKind }) {
  const audiences = audiencesByKind[kind];
  const [audience, setAudience] = useState<RespondentType>(audiences[0]!);
  const [n, setN] = useState(1);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function issue(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ codes: string[] }>(`${base}/${publicNumber}/codigos`, { body: { audience, n } });
      setCodes(r.codes);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }
  const text = codes.join("\n");
  return (
    <div className="space-y-3">
      <form className="flex flex-wrap items-end gap-3" onSubmit={issue}>
        <Field id="ic-aud" label="Destinatario">
          <Select id="ic-aud" value={audience} onChange={(e) => setAudience(e.target.value as RespondentType)}>
            {audiences.map((a) => <option key={a} value={a}>{respondentLabel[a]}</option>)}
          </Select>
        </Field>
        <Field id="ic-n" label="Cantidad"><Input id="ic-n" type="number" min={1} max={500} value={n} onChange={(e) => setN(Number(e.target.value) || 1)} /></Field>
        <Button type="submit" disabled={busy}>{busy ? "Emitiendo…" : "Emitir códigos"}</Button>
      </form>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      {codes.length > 0 && (
        <Alert tone="warning" title="Copia estos códigos ahora">
          <p>Koinonos guarda solo una huella de cada código: si cierras esta página, no se pueden volver a mostrar. Entrega un código distinto a cada persona.</p>
          <pre className="mt-3 max-h-64 overflow-auto rounded bg-white p-3 font-mono text-sm">{text}</pre>
          <div className="mt-3 flex flex-wrap gap-3">
            <Button type="button" variant="ghost" onClick={() => void navigator.clipboard.writeText(text)}>Copiar</Button>
            <a className="inline-flex min-h-11 items-center font-semibold underline" download={`bolsa-${publicNumber}-codigos.txt`}
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}>Descargar .txt</a>
          </div>
        </Alert>
      )}
    </div>
  );
}

export function BlindInvoiceForm({ publicNumber }: { publicNumber: number }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const { busy, submit, feedback } = useSubmit(`${base}/${publicNumber}/factura`);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ from, to }, (r) => `Glosa: ${String(r.description)}`); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="bi-from" label="Desde"><Input id="bi-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="bi-to" label="Hasta"><Input id="bi-to" type="date" required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {feedback}
      <Button type="submit" variant="ghost" disabled={busy}>Generar glosa</Button>
    </form>
  );
}

/** Canje del código en el portal del paciente. */
export function RedeemCodeForm({ patientId }: { patientId: string }) {
  const [code, setCode] = useState("");
  const { busy, submit, feedback } = useSubmit("/api/portal/canjear");
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await submit({ patientId, code }, () => "Código canjeado. Ya puedes reservar tus sesiones en Agenda.")) setCode("");
    }}>
      <Field id="rc-code" label="Código de acceso" hint="Lo recibiste de tu Campo o institución. Formato PA-XXXX-XXXX-XXXX o IN-XXXX-XXXX-XXXX.">
        <Input id="rc-code" required autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      </Field>
      {feedback}
      <Button type="submit" disabled={busy || code.trim().length < 17}>{busy ? "Canjeando…" : "Canjear código"}</Button>
    </form>
  );
}
