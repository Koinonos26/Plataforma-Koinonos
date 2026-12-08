import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { LogoutButton } from "@/modules/patient-portal/ui/logout-button";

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
      <a href="#contenido" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:p-2">
        Saltar al contenido
      </a>
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/clinico" className="flex items-center gap-3">
            <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
            <span className="font-display text-lg font-bold">{brand.name} · Portal Clínico</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {s && <span className="hidden sm:inline">{s.name}</span>}
            <LogoutButton />
          </div>
        </div>
        <nav aria-label="Portal clínico" className="mx-auto max-w-6xl overflow-x-auto px-4">
          <ul className="flex gap-1">
            {nav.map((n) => (
              <li key={n.href}>
                <Link href={n.href as "/clinico"} className="inline-flex min-h-11 items-center whitespace-nowrap px-3 font-semibold hover:text-koinonos-secondary">{n.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
