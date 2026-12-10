"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Check, Field, Input, Select } from "@/shared/ui/form";
import { isClinicalRole, staffRoleLabel, type StaffRole } from "../domain/team";

const empty = { email: "", name: "", rnpi: "", specialties: "", rnpiVerified: false, acceptsMinors: false, canPrescribe: false };

export function TeamForm({ roles }: { roles: StaffRole[] }) {
  const router = useRouter();
  const [role, setRole] = useState<StaffRole>(roles[0] ?? "PSYCHOLOGIST");
  const [v, setV] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const clinical = isClinicalRole(role);
  const set = <K extends keyof typeof empty>(k: K, val: (typeof empty)[K]) => setV((p) => ({ ...p, [k]: val }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/admin/equipo", { body: { ...v, role } });
      setMsg({ tone: "success", text: `${v.name} quedó registrado. Ya puede entrar por "Equipo" en la página de ingreso con su cuenta de Google.` });
      setV(empty);
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
      <Field id="tm-name" label="Nombre completo">
        <Input id="tm-name" required minLength={3} maxLength={120} autoComplete="off" value={v.name} onChange={(e) => set("name", e.target.value)} />
      </Field>
      <Field id="tm-email" label="Correo de Google" hint="El mismo con que entrará a la plataforma.">
        <Input id="tm-email" type="email" required autoComplete="off" value={v.email} onChange={(e) => set("email", e.target.value)} />
      </Field>
      <Field id="tm-role" label="Rol">
        <Select id="tm-role" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
          {roles.map((r) => <option key={r} value={r}>{staffRoleLabel[r]}</option>)}
        </Select>
      </Field>
      {clinical && (
        <>
          <Field id="tm-rnpi" label="N° de registro de prestador (Superintendencia de Salud)" hint="Se revisa en rnpi.superdesalud.gob.cl.">
            <Input id="tm-rnpi" inputMode="numeric" maxLength={20} value={v.rnpi} onChange={(e) => set("rnpi", e.target.value)} />
          </Field>
          <Field id="tm-spec" label="Especialidades" hint="Separadas por coma. Por ejemplo: adultos, duelo, ansiedad.">
            <Input id="tm-spec" maxLength={300} value={v.specialties} onChange={(e) => set("specialties", e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Check id="tm-verified" checked={v.rnpiVerified} onChange={(c) => set("rnpiVerified", c)}
              label="Revisé el registro en la Superintendencia y está vigente (sin esto no puede firmar recetas ni licencias)" />
            <Check id="tm-minors" checked={v.acceptsMinors} onChange={(c) => set("acceptsMinors", c)} label="Atiende a menores de 18 años" />
            <Check id="tm-rx" checked={v.canPrescribe} onChange={(c) => set("canPrescribe", c)} label="Puede recetar medicamentos" />
          </div>
        </>
      )}
      <div className="space-y-3 sm:col-span-2">
        {msg && <Alert tone={msg.tone} live={msg.tone === "danger" ? "assertive" : "polite"}>{msg.text}</Alert>}
        <Button type="submit" disabled={busy || v.name.trim().length < 3 || !v.email.includes("@")}>{busy ? "Guardando…" : "Registrar en el equipo"}</Button>
      </div>
    </form>
  );
}
