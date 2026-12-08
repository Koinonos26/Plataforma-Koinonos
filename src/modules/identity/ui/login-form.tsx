"use client";
import { startAuthentication } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";

type Step = "password" | "mfa" | "mfa_enroll";
type Done = { step: "done"; next: string };

const safeNext = (n: string | null | undefined) => (n && n.startsWith("/") && !n.startsWith("//") ? n : null);

/**
 * Ingreso en dos pasos. Los roles clínicos, institucionales y de administración
 * siempre pasan por el segundo factor; si aún no lo tienen, lo crean aquí.
 */
export function LoginForm({ next, initialStep, notice, claveUnica, google = false }: { next?: string; initialStep?: Step; notice?: string; claveUnica: boolean; google?: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(initialStep ?? "password");
  const [methods, setMethods] = useState<string[]>(["TOTP"]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enroll, setEnroll] = useState<{ secret: string; otpauth: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const finish = (r: Done) => router.replace((safeNext(next) ?? r.next) as "/portal");

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(messageFor(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function onPassword(e: React.FormEvent) {
    e.preventDefault();
    const r = await run(() => api<Done | { step: "mfa"; methods: string[] } | { step: "mfa_enroll" }>("/api/auth/login", { body: { email, password } }));
    if (!r) return;
    if (r.step === "done") return finish(r);
    if (r.step === "mfa") setMethods(r.methods);
    setStep(r.step);
  }

  async function startEnroll() {
    const r = await run(() => api<{ secret: string; otpauth: string }>("/api/auth/mfa/enroll/start", { body: {} }));
    if (r) setEnroll(r);
  }

  async function onCode(e: React.FormEvent) {
    e.preventDefault();
    const path = step === "mfa" ? "/api/auth/mfa/totp" : "/api/auth/mfa/enroll/confirm";
    const r = await run(() => api<Done>(path, { body: { code } }));
    if (r) finish(r);
  }

  async function onPasskey() {
    const r = await run(async () => {
      const optionsJSON = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/mfa/passkey/options", { body: {} });
      const response = await startAuthentication({ optionsJSON });
      return api<Done>("/api/auth/mfa/passkey/verify", { body: response });
    });
    if (r) finish(r);
  }

  return (
    <div className="space-y-5">
      {notice && <Alert tone="warning">{notice}</Alert>}
      {step === "password" && (
        <form onSubmit={onPassword} className="space-y-4" noValidate>
          <Field id="email" label="Correo electrónico">
            <Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field id="password" label="Contraseña">
            <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button type="submit" block disabled={busy}>{busy ? "Ingresando…" : "Ingresar"}</Button>
          {google && (
            <a href="/api/auth/google/start" className="k-btn k-btn-ghost w-full">Ingresar con Google</a>
          )}
          {claveUnica && (
            <a href="/api/auth/claveunica/start" className="k-btn k-btn-ghost w-full">Ingresar con ClaveÚnica</a>
          )}
        </form>
      )}

      {step === "mfa" && (
        <form onSubmit={onCode} className="space-y-4" noValidate>
          <p>Tu cuenta tiene acceso a información protegida. Confirma que eres tú con tu segundo factor.</p>
          {methods.includes("TOTP") && (
            <>
              <Field id="code" label="Código de 6 dígitos de tu app autenticadora">
                <Input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Button type="submit" block disabled={busy || code.length !== 6}>Confirmar</Button>
            </>
          )}
          {methods.includes("PASSKEY") && (
            <Button type="button" variant="ghost" block onClick={onPasskey} disabled={busy}>Usar mi passkey (huella, rostro o PIN)</Button>
          )}
        </form>
      )}

      {step === "mfa_enroll" && (
        <div className="space-y-4">
          <p>Tu rol exige un segundo factor. Configúralo una vez con una app autenticadora (Google Authenticator, Microsoft Authenticator u otra).</p>
          {!enroll ? (
            <Button type="button" block onClick={startEnroll} disabled={busy}>Crear mi segundo factor</Button>
          ) : (
            <form onSubmit={onCode} className="space-y-4" noValidate>
              <ol className="list-decimal space-y-2 pl-5">
                <li>
                  En tu celular, <a className="font-semibold underline" href={enroll.otpauth}>abre este enlace</a> o agrega una cuenta manual con esta clave:
                  <code className="mt-1 block break-all rounded bg-koinonos-bg p-2 font-mono text-sm" aria-label="Clave secreta">{enroll.secret.match(/.{1,4}/g)?.join(" ")}</code>
                </li>
                <li>Escribe el código de 6 dígitos que muestra la app.</li>
              </ol>
              <Field id="code" label="Código de 6 dígitos">
                <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              </Field>
              <Button type="submit" block disabled={busy || code.length !== 6}>Activar y entrar</Button>
            </form>
          )}
        </div>
      )}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    </div>
  );
}
