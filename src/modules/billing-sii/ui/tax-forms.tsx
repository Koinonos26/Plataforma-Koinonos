"use client";
import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { Field, Input, Select } from "@/shared/ui/form";
import { useSubmit } from "@/shared/ui/use-submit";

const newKey = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
};

/** Carga de un CAF descargado del SII (XML). */
export function CafUploadForm() {
  const [issuer, setIssuer] = useState<"SPA" | "FOUNDATION">("SPA");
  const [xml, setXml] = useState("");
  const [name, setName] = useState("");
  const { busy, submit, feedback } = useSubmit("/api/admin/tributario/caf");
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ issuer, xml }, (r) => `CAF cargado: tipo ${String(r.dteType)}, folios ${String(r.from)} a ${String(r.to)}.`); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="caf-issuer" label="Emisor">
          <Select id="caf-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value as "SPA" | "FOUNDATION")}>
            <option value="SPA">Koinonos SpA (33, 41, 61)</option>
            <option value="FOUNDATION">Fundación (34, 61)</option>
          </Select>
        </Field>
        <Field id="caf-file" label="Archivo CAF (.xml)" hint={name || undefined}>
          <Input id="caf-file" type="file" accept=".xml,text/xml,application/xml" required onChange={async (e) => {
            const f = e.target.files?.[0];
            setName(f?.name ?? "");
            setXml(f ? await f.text() : "");
          }} />
        </Field>
      </div>
      <Button type="submit" disabled={busy || !xml}>{busy ? "Cargando…" : "Cargar CAF"}</Button>
      {feedback}
    </form>
  );
}

/** Factura B2B o factura ciega de una bolsa pastoral. */
export function B2bInvoiceForm() {
  const [issuer, setIssuer] = useState<"SPA" | "FOUNDATION">("SPA");
  const [blind, setBlind] = useState(false);
  const [receiverRut, setReceiverRut] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [bag, setBag] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [key, setKey] = useState(newKey);
  const { busy, submit, feedback } = useSubmit("/api/admin/tributario/facturas");
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault();
      const body = { issuer, receiverRut, receiverName, amountClp: Number(amount), idempotencyKey: key,
        ...(blind ? { bagPublicNumber: Number(bag), from, to } : { description }) };
      const r = await submit(body, () => "Factura en cola de emisión.");
      if (r) setKey(newKey());
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="inv-issuer" label="Emisor">
          <Select id="inv-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value as "SPA" | "FOUNDATION")}>
            <option value="SPA">Koinonos SpA · factura afecta 33</option>
            <option value="FOUNDATION">Fundación · factura exenta 34</option>
          </Select>
        </Field>
        <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} /> Factura ciega de bolsa pastoral</label>
        <Field id="inv-rut" label="RUT del cliente"><Input id="inv-rut" required value={receiverRut} onChange={(e) => setReceiverRut(e.target.value)} /></Field>
        <Field id="inv-name" label="Razón social"><Input id="inv-name" required minLength={3} value={receiverName} onChange={(e) => setReceiverName(e.target.value)} /></Field>
        <Field id="inv-amount" label="Monto total (CLP, IVA incluido si es 33)"><Input id="inv-amount" required inputMode="numeric" pattern="[0-9]+" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        {blind ? (
          <>
            <Field id="inv-bag" label="N° público de la bolsa"><Input id="inv-bag" required inputMode="numeric" pattern="[0-9]+" value={bag} onChange={(e) => setBag(e.target.value)} /></Field>
            <Field id="inv-from" label="Desde"><Input id="inv-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field id="inv-to" label="Hasta"><Input id="inv-to" type="date" required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </>
        ) : (
          <Field id="inv-desc" label="Glosa"><Input id="inv-desc" required minLength={5} maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        )}
      </div>
      {blind && <p className="text-xs">La glosa la arma la base: «Bolsa Institucional Anónima N° X: N créditos ejecutados». No incluye nombres de personas ni de la congregación.</p>}
      <Button type="submit" disabled={busy}>{busy ? "Guardando…" : "Poner en cola"}</Button>
      {feedback}
    </form>
  );
}

/** Documento de compra para el crédito fiscal. */
export function PurchaseForm({ defaultPeriod }: { defaultPeriod: string }) {
  const [f, setF] = useState({ issuer: "SPA", period: defaultPeriod, supplierRut: "", docType: "33", folio: "", netClp: "0", exemptClp: "0", ivaClp: "0", usage: "COMUN" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, submit, feedback } = useSubmit("/api/admin/tributario/compras");
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      void submit({ ...f, docType: Number(f.docType), folio: Number(f.folio), netClp: Number(f.netClp), exemptClp: Number(f.exemptClp), ivaClp: Number(f.ivaClp) }, () => "Compra registrada.");
    }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="pu-issuer" label="Emisor"><Select id="pu-issuer" value={f.issuer} onChange={set("issuer")}><option value="SPA">SpA</option><option value="FOUNDATION">Fundación</option></Select></Field>
        <Field id="pu-period" label="Período (AAAA-MM-01)"><Input id="pu-period" required pattern="\d{4}-\d{2}-01" value={f.period} onChange={set("period")} /></Field>
        <Field id="pu-rut" label="RUT proveedor"><Input id="pu-rut" required value={f.supplierRut} onChange={set("supplierRut")} /></Field>
        <Field id="pu-type" label="Tipo"><Select id="pu-type" value={f.docType} onChange={set("docType")}>{["33", "34", "46", "56", "61"].map((t) => <option key={t}>{t}</option>)}</Select></Field>
        <Field id="pu-folio" label="Folio"><Input id="pu-folio" required inputMode="numeric" pattern="[0-9]+" value={f.folio} onChange={set("folio")} /></Field>
        <Field id="pu-usage" label="Uso del crédito"><Select id="pu-usage" value={f.usage} onChange={set("usage")}>
          <option value="AFECTO">Solo ventas afectas (crédito íntegro)</option>
          <option value="COMUN">Uso común (proporcional, Art. 23 N° 3)</option>
          <option value="EXENTO">Solo ventas exentas (sin crédito)</option>
        </Select></Field>
        <Field id="pu-net" label="Neto"><Input id="pu-net" inputMode="numeric" pattern="[0-9]+" value={f.netClp} onChange={set("netClp")} /></Field>
        <Field id="pu-exe" label="Exento"><Input id="pu-exe" inputMode="numeric" pattern="[0-9]+" value={f.exemptClp} onChange={set("exemptClp")} /></Field>
        <Field id="pu-iva" label="IVA"><Input id="pu-iva" inputMode="numeric" pattern="[0-9]+" value={f.ivaClp} onChange={set("ivaClp")} /></Field>
      </div>
      <Button type="submit" disabled={busy}>{busy ? "Guardando…" : "Registrar compra"}</Button>
      {feedback}
    </form>
  );
}

export function F29Recompute({ issuer, period }: { issuer: string; period: string }) {
  const { busy, submit, feedback } = useSubmit("/api/admin/tributario/f29");
  return (
    <span>
      <Button variant="link" disabled={busy} onClick={() => void submit({ issuer, period }, () => "Borrador recalculado.")}>{busy ? "…" : "Recalcular"}</Button>
      {feedback}
    </span>
  );
}

export function RefundForm({ paymentId, max }: { paymentId: string; max: number }) {
  const [amount, setAmount] = useState(String(max));
  const [reason, setReason] = useState("");
  const { busy, submit, feedback } = useSubmit(`/api/admin/pagos/${paymentId}/devolucion`);
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void submit({ amountClp: Number(amount), reason }, (r) => `Devolución registrada; ${String(r.creditNotes)} nota(s) de crédito en cola.`); }}>
      <Input aria-label="Monto a devolver" className="w-28" inputMode="numeric" pattern="[0-9]+" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Input aria-label="Motivo" placeholder="Motivo" minLength={5} required value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button type="submit" variant="danger" disabled={busy}>Devolver</Button>
      {feedback}
    </form>
  );
}
