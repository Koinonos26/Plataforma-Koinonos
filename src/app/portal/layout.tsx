import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { LogoutButton } from "@/modules/patient-portal/ui/logout-button";

const nav = [
  { href: "/portal", label: "Mi camino" },
  { href: "/portal/agenda", label: "Agenda" },
  { href: "/portal/bitacora", label: "Bitácora" },
  { href: "/portal/planes", label: "Planes" },
  { href: "/portal/pagos", label: "Pagos" },
  { href: "/portal/canjear", label: "Código" },
  { href: "/portal/craft", label: "Familias" },
  { href: "/portal/arcop", label: "Mis datos" },
  { href: "/ayuda", label: "Ayuda" },
] as const;

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  return (
    <>
      <a href="#contenido" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:p-2">
        Saltar al contenido
      </a>
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/portal" className="flex items-center gap-3">
            <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
            <span className="font-display text-lg font-bold">{brand.name}</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {s && <span className="hidden sm:inline">Hola, {s.name.split(" ")[0]}</span>}
            <LogoutButton />
          </div>
        </div>
        <nav aria-label="Portal" className="mx-auto max-w-5xl overflow-x-auto px-4">
          <ul className="flex gap-1">
            {nav.map((n) => (
              <li key={n.href}><Link href={n.href} className="inline-flex min-h-11 items-center px-3 font-semibold hover:text-koinonos-secondary">{n.label}</Link></li>
            ))}
          </ul>
        </nav>
      </header>
      <main id="contenido" className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-5xl px-4 pb-10 text-sm">
        <Link className="font-semibold underline" href="/ayuda">Necesito ayuda</Link> · En una emergencia: <a className="font-semibold underline" href="tel:*4141">*4141</a> · <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a> · Urgencias <a className="font-semibold underline" href="tel:131">131</a>
      </footer>
    </>
  );
}
