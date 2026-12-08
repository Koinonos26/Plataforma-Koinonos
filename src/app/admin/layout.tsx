import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { LogoutButton } from "@/modules/patient-portal/ui/logout-button";
import { can } from "@/lib/security/rbac";
import { presentationEnabled } from "@/modules/identity/application/presentation";

const navLink = "inline-flex min-h-11 items-center whitespace-nowrap px-3 font-semibold hover:text-koinonos-secondary";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  return (
    <>
      <a href="#contenido" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:p-2">
        Saltar al contenido
      </a>
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/admin" className="flex items-center gap-3">
            <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
            <span className="font-display text-lg font-bold">{brand.name} · Administración</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {s && <span className="hidden sm:inline">{s.name}</span>}
            <LogoutButton />
          </div>
        </div>
        <nav aria-label="Administración" className="mx-auto max-w-6xl overflow-x-auto px-4">
          <ul className="flex gap-1">
            {s && can(s.role, "admin.users") && <li><Link href="/admin/operaciones" className={navLink}>Operaciones</Link></li>}
            {s && can(s.role, "finance.billing") && <li><Link href="/admin/liquidaciones" className={navLink}>Liquidaciones</Link></li>}
            {s && can(s.role, "finance.billing") && <li><Link href="/admin/tributario" className={navLink}>Tributario</Link></li>}
            {s && can(s.role, "executive.panel") && <li><Link href="/admin/panel" className={navLink}>Panel</Link></li>}
            {s && can(s.role, "audit.read") && <li><Link href="/admin/auditoria" className={navLink}>Auditoría</Link></li>}
            {s && presentationEnabled() && (s.role === "ADMIN" || s.role === "SUPER_ADMIN") && <li><Link href="/presentacion" className={navLink}>Modo presentación</Link></li>}
          </ul>
        </nav>
      </header>
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
