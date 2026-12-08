"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input } from "@/shared/ui/form";

/** Firma con OTP: leer → declarar → recibir código → ingresar código. */
export function ConsentSigner({ patientId, signerRole, version }: { patientId: string; signerRole: "PATIENT" | "LEGAL_REPRESENTATIVE" | "MINOR_ASSENT"; version: string }) {
  const router = useRouter();
  const [read, setRead] = useState(false);
  const [assentPhone, setAssentPhone] = useState("");
  const [pending, setPending] = useState<{ consentId: string; challengeId: string; sentTo: string; testCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ consentId: string; challengeId: string; sentTo: string; testCode?: string }>("/api/consent/start", {
        body: { patientId, signerRole, ...(signerRole === "MINOR_ASSENT" && assentPhone ? { assentPhone } : {}) },
      });
      setPending(r);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }

  async function sign(e: React.FormEvent) {
    e.preventDefault();
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/consent/sign", { body: { consentId: pending.consentId, challengeId: pending.challengeId, code } });
      setDone(true);
      router.refresh();
    } catch (err) {
      const left = err instanceof ApiError ? err.body.attemptsLeft : undefined;
      setError(`${messageFor(err)}${typeof left === "number" ? ` Te quedan ${left} intentos.` : ""}`);
      if (err instanceof ApiError && (err.code === "OTP_LOCKED" || err.code === "OTP_EXPIRED")) setPending(null);
    } finally {
      setBusy(false);
    }
  }

  if (done) return <Alert tone="success" title="Firma registrada">Guardamos tu firma con fecha, hora y la versión {version} del documento.</Alert>;

  return (
    <div className="space-y-4">
      {!pending ? (
        <>
          <Check id={`read-${signerRole}`} checked={read} onChange={setRead}
            label={signerRole === "MINOR_ASSENT"
              ? "Leí este texto junto al niño, niña o adolescente y respondí sus preguntas."
              : "Leí el documento completo y pude resolver mis dudas."} />
          {signerRole === "MINOR_ASSENT" && (
            <Field id="assentPhone" label="Celular del adolescente (opcional)" hint="Si no tiene, enviaremos el código a tu celular.">
              <Input id="assentPhone" type="tel" value={assentPhone} onChange={(e) => setAssentPhone(e.target.value)} />
            </Field>
          )}
          <Button onClick={send} disabled={!read || busy} block>{busy ? "Enviando código…" : "Enviar código por WhatsApp"}</Button>
        </>
      ) : (
        <form onSubmit={sign} className="space-y-4" noValidate>
          {pending.testCode ? (
            <Alert tone="warning">Entorno de pruebas: WhatsApp aún no está conectado, así que el código no llega al celular. Tu código es <strong className="font-mono text-lg">{pending.testCode}</strong>. Vence en 5 minutos.</Alert>
          ) : (
            <p>Enviamos un código de 6 dígitos a <strong>{pending.sentTo}</strong>. Vence en 5 minutos.</p>
          )}
          <Field id={`otp-${signerRole}`} label="Código">
            <Input id={`otp-${signerRole}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </Field>
          <Button type="submit" variant="cta" block disabled={busy || code.length !== 6}>Firmar</Button>
          <Button type="button" variant="link" onClick={() => { setPending(null); setCode(""); }}>Pedir un código nuevo</Button>
        </form>
      )}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    </div>
  );
}
