"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, messageFor } from "@/shared/lib/api";
import { isValidRut, formatRut } from "@/lib/security/rut";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ChoiceGroup, Check, Field, Input, describedBy } from "@/shared/ui/form";

/**
 * Registro de cuenta: paciente adulto o apoderado de un NNA.
 * Con `google`, el correo ya viene verificado por Google y no se pide contraseña.
 */
export function RegisterForm({ plan, google }: { plan?: string; google?: { email: string; name: string } }) {
  const router = useRouter();
  const [role, setRole] = useState<"PATIENT" | "GUARDIAN">();
  const [f, setF] = useState({ displayName: google?.name ?? "", email: google?.email ?? "", phone: "", rut: "", password: "" });
  const [accept, setAccept] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  function validate(): boolean {
    const er: Record<string, string> = {};
    if (!role) er.role = "Elige una opción";
    if (f.displayName.trim().length < 2) er.displayName = "Escribe tu nombre";
    if (!/^\S+@\S+\.\S+$/.test(f.email)) er.email = "Correo no válido";
    if (!/^(\+?56)?\s?9\s?\d{4}\s?\d{4}$/.test(f.phone.trim())) er.phone = "Usa un celular chileno: 9 XXXX XXXX";
    if (!isValidRut(f.rut)) er.rut = "RUT no válido";
    if (!google && f.password.length < 10) er.password = "Mínimo 10 caracteres";
    if (!accept) er.accept = "Debes aceptar para continuar";
    setErrors(er);
    return Object.keys(er).length === 0;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    setBusy(true);
    setError(null);
    try {
      if (google) {
        const { displayName, phone, rut } = f;
        await api("/api/auth/register/google", { body: { displayName, phone, rut, role, acceptPrivacy: accept } });
      } else {
        await api("/api/auth/register", { body: { ...f, role, acceptPrivacy: accept } });
      }
      router.replace((plan ? `/portal?plan=${encodeURIComponent(plan)}` : "/portal") as "/portal");
    } catch (err) {
      if (err instanceof ApiError && err.code === "VALIDATION") {
        const issues = (err.body.issues ?? []) as { path: string[]; message: string }[];
        setErrors(Object.fromEntries(issues.map((i) => [i.path[0] ?? "form", i.message])));
      }
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const inv = (k: string) => (errors[k] ? true : undefined);
  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <ChoiceGroup name="role" legend="¿Quién se va a atender?" value={role} onChange={setRole}
        options={[{ value: "PATIENT", label: "Yo (tengo 18 años o más)" }, { value: "GUARDIAN", label: "Mi hijo, hija o un NNA a mi cuidado" }]} />
      {errors.role && <p role="alert" className="text-sm font-semibold text-light-red">{errors.role}</p>}
      <Field id="displayName" label={role === "GUARDIAN" ? "Tu nombre (madre, padre o tutor)" : "Tu nombre"} error={errors.displayName}>
        <Input id="displayName" autoComplete="name" value={f.displayName} onChange={set("displayName")} aria-invalid={inv("displayName")} aria-describedby={describedBy("displayName", undefined, errors.displayName)} />
      </Field>
      <Field id="rut" label="Tu RUT" hint="Ej.: 12.345.678-5" error={errors.rut}>
        <Input id="rut" inputMode="text" autoComplete="off" value={f.rut} onChange={set("rut")} onBlur={() => isValidRut(f.rut) && setF((x) => ({ ...x, rut: formatRut(x.rut) }))} aria-invalid={inv("rut")} aria-describedby={describedBy("rut", "x", errors.rut)} />
      </Field>
      <Field id="email" label="Correo electrónico" hint={google ? "Es tu cuenta de Google. Con ella ingresarás siempre." : undefined} error={errors.email}>
        <Input id="email" type="email" autoComplete="email" value={f.email} onChange={set("email")} readOnly={!!google} aria-invalid={inv("email")} aria-describedby={describedBy("email", google ? "x" : undefined, errors.email)} />
      </Field>
      <Field id="phone" label="Celular" hint="Te enviaremos por WhatsApp el código para firmar el consentimiento." error={errors.phone}>
        <Input id="phone" type="tel" autoComplete="tel" value={f.phone} onChange={set("phone")} aria-invalid={inv("phone")} aria-describedby={describedBy("phone", "x", errors.phone)} />
      </Field>
      {!google && <Field id="password" label="Contraseña" hint="Mínimo 10 caracteres. Una frase fácil de recordar funciona bien." error={errors.password}>
        <Input id="password" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} aria-invalid={inv("password")} aria-describedby={describedBy("password", "x", errors.password)} />
      </Field>}
      <Check id="accept" checked={accept} onChange={setAccept}
        label={<>Acepto el tratamiento de mis datos según la <Link className="underline" href="/privacidad">política de privacidad</Link> (Ley N° 21.719).</>} />
      {errors.accept && <p role="alert" className="text-sm font-semibold text-light-red">{errors.accept}</p>}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      <Button type="submit" variant="cta" block size="lg" disabled={busy}>{busy ? "Creando tu cuenta…" : "Crear mi cuenta"}</Button>
    </form>
  );
}
