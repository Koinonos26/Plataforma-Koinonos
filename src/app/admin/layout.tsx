import { getSession } from "@/modules/identity/infrastructure/next-session";
import { AppHeader } from "@/shared/ui/app-header";
import { can } from "@/lib/security/rbac";
import { presentationEnabled } from "@/modules/identity/application/presentation";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  const nav = [
    { href: "/admin/operaciones", label: "Operaciones", show: !!s && can(s.role, "admin.users") },
    { href: "/admin/liquidaciones", label: "Liquidaciones", show: !!s && can(s.role, "finance.billing") },
    { href: "/admin/tributario", label: "Tributario", show: !!s && can(s.role, "finance.billing") },
    { href: "/admin/panel", label: "Panel", show: !!s && can(s.role, "executive.panel") },
    { href: "/admin/equipo", label: "Equipo", show: !!s && can(s.role, "admin.users") },
    { href: "/admin/agente", label: "Agente", show: !!s && can(s.role, "admin.users") },
    { href: "/admin/auditoria", label: "Auditoría", show: !!s && can(s.role, "audit.read") },
    { href: "/presentacion", label: "Modo presentación", show: !!s && presentationEnabled() && (s.role === "ADMIN" || s.role === "SUPER_ADMIN") },
  ].filter((n) => n.show).map(({ href, label }) => ({ href, label }));
  return (
    <>
      <AppHeader home="/admin" area="Administración" userName={s?.name} nav={nav} navLabel="Administración" />
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
