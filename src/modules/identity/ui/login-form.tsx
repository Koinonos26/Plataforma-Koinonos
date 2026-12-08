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

export type Audience = "publico" | "equipo";

/**
 * Ingreso segmentado.
 * - Público (pacientes y familias): solo con su cuenta de Google.
 * - Equipo (profesionales y directivos): Google o correo, y siempre un código
 *   de app autenticadora; si aún no lo tienen, lo activan aquí con un QR.
 */
export function LoginForm({ next, initialStep, notice, claveUnica, google = false, audience = "publico" }: { next?: string; initialStep?: Step; notice?: string; claveUnica: boolean; google?: boolean; audience?: Audience }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(initialStep ?? "password");
  const [methods, setMethods] = useState<string[]>(["TOTP"]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enroll, setEnroll] = useState<{ secret: string; otpauth: string; qr: string } | null>(null);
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
    const r = await run(() => api<{ secret: string; otpauth: string; qr: string }>("/api/auth/mfa/enroll/start", { body: {} }));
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
      {step === "password" && audience === "publico" && (
        <div className="space-y-4">
          {google ? (
            <a href="/api/auth/google/start" className="k-btn k-btn-primary w-full">Ingresar con Google</a>
          ) : (
            <Alert tone="warning">El ingreso con Google aún no está disponible.</Alert>
          )}
          {claveUnica && (
            <a href="/api/auth/claveunica/start" className="k-btn k-btn-ghost w-full">Ingresar con ClaveÚnica</a>
          )}
          <p className="text-sm opacity-80">Si es tu primera vez, te pediremos unos pocos datos para crear tu cuenta. No necesitas contraseña.</p>
        </div>
      )}

      {step === "password" && audience === "equipo" && (
        <form onSubmit={onPassword} className="space-y-4" noValidate>
          <p className="text-sm opacity-80">Por la información clínica a la que accedes, después de ingresar te pediremos un código de Google Authenticator.</p>
          {google && (
            <a href="/api/auth/google/start?perfil=equipo" className="k-btn k-btn-primary w-full">Ingresar con Google</a>
          )}
          <details className="rounded border border-koinonos-border p-3" open={!google}>
            <summary className="cursor-pointer font-semibold">Ingresar con correo y contraseña</summary>
            <div className="mt-3 space-y-4">
              <Field id="email" label="Correo electrónico">
                <Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field id="password" label="Contraseña">
                <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Button type="submit" block disabled={busy}>{busy ? "Ingresando…" : "Ingresar"}</Button>
            </div>
          </details>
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
          <p>Como parte del equipo, tu cuenta necesita un segundo factor. Lo configuras una sola vez con la app Google Authenticator (o Microsoft Authenticator).</p>
          {!enroll ? (
            <Button type="button" block onClick={startEnroll} disabled={busy}>Crear mi segundo factor</Button>
          ) : (
            <form onSubmit={onCode} className="space-y-4" noValidate>
              <ol className="list-decimal space-y-3 pl-5">
                <li>Instala <strong>Google Authenticator</strong> en tu celular (App Store o Google Play).</li>
                <li>
                  En la app toca <strong>+</strong> y luego <strong>Escanear un código QR</strong>. Apunta la cámara a este código:
                  {/* eslint-disable-next-line @next/next/no-img-element -- data URL generada en el servidor */}
                  <img src={enroll.qr} alt="Código QR para Google Authenticator" width={240} height={240} className="mx-auto mt-2 rounded bg-white p-2" />
                </li>
                <li>
                  ¿No puedes escanear? Elige <strong>Ingresar una clave de configuración</strong> y escribe esta clave
                  (o, desde el celular, <a className="font-semibold underline" href={enroll.otpauth}>abre este enlace</a>):
                  <code className="mt-1 block break-all rounded bg-koinonos-bg p-2 font-mono text-sm" aria-label="Clave secreta">{enroll.secret.match(/.{1,4}/g)?.join(" ")}</code>
                </li>
                <li>Escribe abajo el código de 6 dígitos que aparece en la app bajo KOINONOS.</li>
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
