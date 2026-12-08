"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUpload, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Input, Select } from "@/shared/ui/form";
import { useSubmit } from "@/shared/ui/use-submit";
import { clp } from "@/shared/lib/format";
import { accountTypeLabel } from "../domain/monthly";
import { CHILE_BANKS } from "../domain/banks";

/** Carga de la BHE o factura exenta del mes. */
export function InvoiceUploadForm({ settlementId, grossClp, docLabel, receiverRut }: {
  settlementId: string; grossClp: number; docLabel: string; receiverRut: string;
}) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [folio, setFolio] = useState("");
  const [issuerRut, setIssuerRut] = useState("");
  const [gross, setGross] = useState(String(grossClp));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setMsg(null);
    const form = new FormData();
    form.set("file", file);
    form.set("folio", folio);
    form.set("issuerRut", issuerRut);
    form.set("grossClp", gross.replace(/\D/g, ""));
    try {
      const r = await apiUpload(`/api/clinico/billetera/liquidaciones/${settlementId}/documento`, form);
      const batch = r.batch === "BATCH_1" ? "Lote 1" : r.batch === "BATCH_2" ? "Lote 2" : "el Lote 1 del mes siguiente";
      setMsg(r.status === "VALIDATED"
        ? { tone: "success", text: `Documento validado. Se paga en ${batch}.` }
        : { tone: "warning", text: `Documento recibido. Finanzas revisará el receptor y el monto porque no se pudieron leer del archivo; si se aprueba, se paga en ${batch}.` });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={onSubmit}>
      <p className="text-sm">
        Emite tu {docLabel} a Koinonos SpA, RUT {receiverRut}, por exactamente {clp(grossClp)} brutos, con la glosa indicada arriba. Sube el PDF o, si lo tienes, el XML del SII (se valida automáticamente).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="inv-file" label="Archivo (PDF o XML, máximo 5 MB)">
          <Input id="inv-file" type="file" required accept="application/pdf,application/xml,text/xml,.pdf,.xml" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field id="inv-folio" label="Folio o número del documento"><Input id="inv-folio" required inputMode="numeric" pattern="[0-9]+" value={folio} onChange={(e) => setFolio(e.target.value)} /></Field>
        <Field id="inv-rut" label="RUT emisor" hint="El tuyo, o el de tu sociedad si facturas como Sociedad de Profesionales."><Input id="inv-rut" required value={issuerRut} onChange={(e) => setIssuerRut(e.target.value)} placeholder="12.345.678-9" /></Field>
        <Field id="inv-gross" label="Monto bruto del documento"><Input id="inv-gross" required inputMode="numeric" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
      </div>
      {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
      <Button type="submit" disabled={busy || !file}>{busy ? "Subiendo…" : "Subir documento"}</Button>
    </form>
  );
}

/** Cuenta bancaria de pago. El número se guarda cifrado; aquí solo se muestran los 4 últimos dígitos. */
export function PayoutAccountForm({ current }: { current: { holderName: string; holderRut: string; bankName: string; accountType: string; accountLast4: string } | null }) {
  const [holderName, setHolderName] = useState(current?.holderName ?? "");
  const [holderRut, setHolderRut] = useState(current?.holderRut ?? "");
  const [bankName, setBankName] = useState(current?.bankName ?? "");
  const [accountType, setAccountType] = useState<keyof typeof accountTypeLabel>((current?.accountType as keyof typeof accountTypeLabel) ?? "CORRIENTE");
  const [accountNumber, setAccountNumber] = useState("");
  const { busy, submit, feedback } = useSubmit("/api/clinico/billetera/cuenta");
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit({ holderName, holderRut, bankName, accountType, accountNumber }, () => "Cuenta guardada."); }}>
      {current && <p className="text-sm">Cuenta registrada: {current.bankName} · {accountTypeLabel[current.accountType as keyof typeof accountTypeLabel] ?? current.accountType} terminada en {current.accountLast4}.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="pa-name" label="Titular"><Input id="pa-name" required minLength={3} value={holderName} onChange={(e) => setHolderName(e.target.value)} /></Field>
        <Field id="pa-rut" label="RUT del titular"><Input id="pa-rut" required value={holderRut} onChange={(e) => setHolderRut(e.target.value)} /></Field>
        <Field id="pa-bank" label="Banco">
          <Select id="pa-bank" required value={bankName} onChange={(e) => setBankName(e.target.value)}>
            <option value="">Elige tu banco</option>
            {CHILE_BANKS.map((b) => <option key={b.code} value={b.name}>{b.name}</option>)}
          </Select>
        </Field>
        <Field id="pa-type" label="Tipo de cuenta">
          <Select id="pa-type" value={accountType} onChange={(e) => setAccountType(e.target.value as keyof typeof accountTypeLabel)}>
            {Object.entries(accountTypeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field id="pa-num" label={current ? "Número de cuenta (vuelve a escribirlo para cambiar los datos)" : "Número de cuenta"}>
          <Input id="pa-num" required inputMode="numeric" autoComplete="off" pattern="[0-9-]{4,20}" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
        </Field>
      </div>
      {feedback}
      <Button type="submit" disabled={busy}>{busy ? "Guardando…" : current ? "Actualizar cuenta" : "Guardar cuenta"}</Button>
    </form>
  );
}

/** Revisión manual de Finanzas: aprobar o rechazar con motivo. */
export function InvoiceReviewForm({ invoiceId }: { invoiceId: string }) {
  const [note, setNote] = useState("");
  const { busy, submit, feedback } = useSubmit(`/api/admin/liquidaciones/documentos/${invoiceId}/revision`);
  return (
    <div className="space-y-2">
      <Field id={`rv-${invoiceId}`} label="Nota (obligatoria para rechazar)"><Input id={`rv-${invoiceId}`} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void submit({ approve: true, note }, () => "Documento aprobado.")}>Aprobar</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void submit({ approve: false, note }, () => "Documento rechazado; el profesional puede subir otro.")}>Rechazar</Button>
      </div>
      {feedback}
    </div>
  );
}
