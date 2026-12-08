"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, messageFor } from "@/shared/lib/api";
import { isValidRut, formatRut } from "@/lib/security/rut";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ChoiceGroup, Field, Input, Select } from "@/shared/ui/form";

/** Ficha administrativa: el adulto la propia; el apoderado la del NNA. */
export function PatientForm({ role }: { role: "PATIENT" | "GUARDIAN" }) {
  const router = useRouter();
  const minor = role === "GUARDIAN";
  const [f, setF] = useState({ fullName: "", rut: "", birthDate: "", isapreName: "", region: "", commune: "", guardianFullName: "", guardianRut: "" });
  const [insurance, setInsurance] = useState<"FONASA" | "ISAPRE" | "NONE" | "OTHER">();
  const [relationship, setRelationship] = useState<"MADRE" | "PADRE" | "TUTOR_LEGAL" | "CUIDADOR_PERSONAL">();
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (f.fullName.trim().length < 3) er.fullName = "Escribe el nombre completo";
    if (!isValidRut(f.rut)) er.rut = "RUT no válido";
    if (!f.birthDate) er.birthDate = "Indica la fecha de nacimiento";
    if (!insurance) er.insurance = "Elige la previsión";
    if (minor && !relationship) er.relationship = "Indica tu relación con el NNA";
    if (minor && !isValidRut(f.guardianRut)) er.guardianRut = "RUT no válido";
    if (minor && f.guardianFullName.trim().length < 3) er.guardianFullName = "Escribe tu nombre completo";
    setErrors(er);
    if (Object.keys(er).length) return;
    setBusy(true);
    setError(null);
    try {
      const body = { ...f, insurance, ...(minor ? { relationship } : {}) };
      const r = await api<{ patientId: string }>("/api/patients", { body });
      router.replace(`/portal/consentimiento?p=${r.patientId}` as "/portal");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? messageFor(new ApiError(409, String(err.code), {})) : messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <Field id="fullName" label={minor ? "Nombre completo del niño, niña o adolescente" : "Tu nombre completo"} error={errors.fullName}>
        <Input id="fullName" autoComplete={minor ? "off" : "name"} value={f.fullName} onChange={set("fullName")} aria-invalid={!!errors.fullName || undefined} />
      </Field>
      <Field id="rut" label={minor ? "RUT del NNA" : "Tu RUT"} error={errors.rut}>
        <Input id="rut" value={f.rut} onChange={set("rut")} onBlur={() => isValidRut(f.rut) && setF((x) => ({ ...x, rut: formatRut(x.rut) }))} aria-invalid={!!errors.rut || undefined} />
      </Field>
      <Field id="birthDate" label="Fecha de nacimiento" error={errors.birthDate}>
        <Input id="birthDate" type="date" value={f.birthDate} onChange={set("birthDate")} aria-invalid={!!errors.birthDate || undefined} />
      </Field>
      <ChoiceGroup name="insurance" legend="Previsión de salud" value={insurance} onChange={setInsurance}
        options={[{ value: "FONASA", label: "Fonasa" }, { value: "ISAPRE", label: "Isapre" }, { value: "NONE", label: "Particular" }, { value: "OTHER", label: "Otra" }]} />
      {errors.insurance && <p role="alert" className="text-sm font-semibold text-light-red">{errors.insurance}</p>}
      {insurance === "ISAPRE" && (
        <Field id="isapreName" label="¿Cuál Isapre?"><Input id="isapreName" value={f.isapreName} onChange={set("isapreName")} /></Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="region" label="Región"><Input id="region" autoComplete="address-level1" value={f.region} onChange={set("region")} /></Field>
        <Field id="commune" label="Comuna"><Input id="commune" autoComplete="address-level2" value={f.commune} onChange={set("commune")} /></Field>
      </div>
      {minor && (
        <fieldset className="space-y-4 rounded-[0.625rem] border border-koinonos-border p-4">
          <legend className="px-1 font-display font-bold">Representante legal</legend>
          <Field id="relationship" label="Tu relación con el NNA" error={errors.relationship}>
            <Select id="relationship" value={relationship ?? ""} onChange={(e) => setRelationship(e.target.value as typeof relationship)}>
              <option value="" disabled>Elige una opción</option>
              <option value="MADRE">Madre</option>
              <option value="PADRE">Padre</option>
              <option value="TUTOR_LEGAL">Tutor(a) legal</option>
              <option value="CUIDADOR_PERSONAL">Persona con cuidado personal</option>
            </Select>
          </Field>
          <Field id="guardianFullName" label="Tu nombre completo" error={errors.guardianFullName}>
            <Input id="guardianFullName" autoComplete="name" value={f.guardianFullName} onChange={set("guardianFullName")} />
          </Field>
          <Field id="guardianRut" label="Tu RUT" error={errors.guardianRut}>
            <Input id="guardianRut" value={f.guardianRut} onChange={set("guardianRut")} />
          </Field>
        </fieldset>
      )}
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      <Button type="submit" block size="lg" disabled={busy}>{busy ? "Guardando…" : "Guardar y continuar"}</Button>
      <p className="text-sm text-koinonos-primary/70">El RUT y el nombre se guardan cifrados. Solo tu equipo tratante los ve.</p>
    </form>
  );
}
