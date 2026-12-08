"use client";
/**
 * Lleva al navegador a la pasarela según lo que devolvió el servidor:
 *   - form: POST a Transbank (token_ws o TBK_TOKEN), como exige Webpay.
 *   - link: navegación a Khipu.
 *   - mpgs: carga checkout.min.js del gateway de Bci Pagos y abre su página.
 *   - done: cargo Oneclick ya resuelto en el servidor.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Select } from "@/shared/ui/form";

export type Redirect =
  | { kind: "form"; url: string; fields: Record<string, string> }
  | { kind: "link"; url: string }
  | { kind: "mpgs"; host: string; sessionId: string }
  | { kind: "done"; status: "PAID" | "FAILED"; paymentId: string };

type Gateway = "WEBPAY_PLUS" | "ONECLICK" | "KHIPU" | "BCI_PAGOS";
export const gatewayText: Record<Gateway, string> = {
  WEBPAY_PLUS: "Webpay (débito, crédito o prepago)",
  BCI_PAGOS: "Tarjeta de crédito o débito (Bci Pagos)",
  ONECLICK: "Tarjeta inscrita: cobro automático de cada cuota",
  KHIPU: "Transferencia simplificada (Khipu)",
};

declare global {
  interface Window {
    Checkout?: { configure(c: { session: { id: string } }): void; showPaymentPage(): void };
  }
}

function postForm(url: string, fields: Record<string, string>) {
  const f = document.createElement("form");
  f.method = "POST";
  f.action = url;
  for (const [k, v] of Object.entries(fields)) {
    const i = document.createElement("input");
    i.type = "hidden";
    i.name = k;
    i.value = v;
    f.appendChild(i);
  }
  document.body.appendChild(f);
  f.submit();
}

function openMpgs(host: string, sessionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${host.replace(/\/$/, "")}/static/checkout/checkout.min.js`;
    s.onload = () => {
      if (!window.Checkout) return reject(new Error("Bci Pagos no cargó su formulario."));
      window.Checkout.configure({ session: { id: sessionId } });
      window.Checkout.showPaymentPage();
      resolve();
    };
    s.onerror = () => reject(new Error("No pudimos abrir Bci Pagos."));
    document.head.appendChild(s);
  });
}

export async function follow(r: Redirect, router: ReturnType<typeof useRouter>): Promise<void> {
  if (r.kind === "form") return postForm(r.url, r.fields);
  if (r.kind === "link") {
    window.location.assign(r.url);
    return;
  }
  if (r.kind === "mpgs") return openMpgs(r.host, r.sessionId);
  router.push(`/portal/pagos?resultado=${r.status === "PAID" ? "ok" : "rechazado"}`);
  router.refresh();
}

function newKey(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Elegir medio de pago y contratar un plan. */
export function CheckoutForm({ patientId, plan, gateways, alternativeLabel }: { patientId: string; plan: string; gateways: Gateway[]; alternativeLabel?: string }) {
  const router = useRouter();
  const [gateway, setGateway] = useState<Gateway | "">(gateways[0] ?? "");
  const [alternative, setAlternative] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Una clave por intento: un doble clic no crea dos contrataciones.
  const [key] = useState(newKey);
  if (gateways.length === 0) return <p className="text-sm">El pago en línea no está disponible ahora. Escríbenos y te ayudamos.</p>;
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!gateway) return;
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ redirect: Redirect }>("/api/portal/checkout", { body: { patientId, plan, gateway, alternative, idempotencyKey: key } });
          await follow(r.redirect, router);
        } catch (err) {
          setError(messageFor(err));
          setBusy(false);
        }
      }}
    >
      <Field id={`gw-${plan}`} label="Medio de pago">
        <Select id={`gw-${plan}`} value={gateway} onChange={(e) => setGateway(e.target.value as Gateway)}>
          {gateways.map((g) => <option key={g} value={g}>{gatewayText[g]}</option>)}
        </Select>
      </Field>
      {alternativeLabel && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={alternative} onChange={(e) => setAlternative(e.target.checked)} /> {alternativeLabel}
        </label>
      )}
      <Button type="submit" variant="cta" disabled={busy || !gateway} className="w-full">{busy ? "Abriendo el pago…" : "Contratar y pagar"}</Button>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    </form>
  );
}

/** Pagar a mano una cuota pendiente o rechazada. */
export function PayInstallmentButton({ paymentId, gateways }: { paymentId: string; gateways: Gateway[] }) {
  const router = useRouter();
  const [gateway, setGateway] = useState<Gateway | "">(gateways[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (gateways.length === 0) return null;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select aria-label="Medio de pago" value={gateway} onChange={(e) => setGateway(e.target.value as Gateway)}>
        {gateways.map((g) => <option key={g} value={g}>{gatewayText[g]}</option>)}
      </Select>
      <Button
        variant="primary"
        disabled={busy || !gateway}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const r = await api<{ redirect: Redirect }>(`/api/portal/pagos/${paymentId}`, { body: { gateway } });
            await follow(r.redirect, router);
          } catch (err) {
            setError(messageFor(err));
            setBusy(false);
          }
        }}
      >
        {busy ? "Abriendo…" : "Pagar"}
      </Button>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    </div>
  );
}

/** Inscribir o dar de baja la tarjeta del cobro automático. */
export function CardActions({ cardId }: { cardId: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ redirect?: Redirect }>(path, { body: {} });
      if (r.redirect) await follow(r.redirect, router);
      else {
        router.refresh();
        setBusy(false);
      }
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" disabled={busy} onClick={() => run("/api/portal/tarjeta")}>{cardId ? "Cambiar tarjeta" : "Inscribir tarjeta"}</Button>
      {cardId && <Button variant="ghost" disabled={busy} onClick={() => run(`/api/portal/tarjeta/${cardId}`)}>Dar de baja</Button>}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    </div>
  );
}
