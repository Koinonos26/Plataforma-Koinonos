import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { AppHeader } from "@/shared/ui/app-header";

export default async function ClinicoLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  const nav = [
    { href: "/clinico", label: "Agenda", show: true },
    { href: "/clinico/pacientes", label: "Pacientes", show: true },
    { href: "/clinico/alertas", label: "Alertas", show: true },
    { href: "/clinico/disponibilidad", label: "Disponibilidad", show: true },
    { href: "/clinico/sma", label: "SMA grupal", show: !!s && can(s.role, "clinical.sma") },
    { href: "/clinico/programas", label: "Programas", show: !!s && can(s.role, "clinical.record.read") },
    { href: "/clinico/billetera", label: "Billetera", show: !!s && can(s.role, "clinical.wallet") },
    { href: "/clinico/arcop", label: "ARCOP", show: !!s && can(s.role, "clinical.arcop.manage") },
  ].filter((n) => n.show);

  return (
    <>
      <AppHeader home="/clinico" area="Portal clínico" userName={s?.name} nav={nav.map(({ href, label }) => ({ href, label }))} navLabel="Portal clínico" />
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
