import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { LogoutButton } from "@/modules/patient-portal/ui/logout-button";
import { NavLinks, type NavItem } from "./nav-links";

/**
 * Encabezado común de los portales (paciente, clínico, administración):
 * marca, nombre del espacio, persona conectada y pestañas de navegación.
 */
export function AppHeader({ home, area, userName, nav, navLabel, width = "max-w-6xl" }: {
  home: string;
  area: string;
  userName?: string | null;
  nav: NavItem[];
  navLabel: string;
  width?: string;
}) {
  const initials = (userName ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return (
    <>
      <a href="#contenido" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:p-2">
        Saltar al contenido
      </a>
      <header className="sticky top-0 z-20 border-b border-koinonos-border bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className={`mx-auto flex ${width} items-center justify-between gap-3 px-4 pt-3`}>
          <Link href={home as "/"} className="flex items-center gap-3 rounded-lg">
            <Image src={brand.symbolPath} alt="" width={38} height={38} priority />
            <span className="leading-tight">
              <span className="block font-sans text-[1.05rem] font-extrabold tracking-[0.08em]">{brand.name}</span>
              <span className="block text-sm font-medium text-koinonos-ink-soft">{area}</span>
            </span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {userName && (
              <span className="hidden items-center gap-2 sm:inline-flex">
                <span aria-hidden className="grid size-9 place-items-center rounded-full bg-koinonos-tint-secondary font-bold text-koinonos-primary">{initials}</span>
                <span className="font-semibold">{userName}</span>
              </span>
            )}
            <LogoutButton />
          </div>
        </div>
        <div className={`mx-auto ${width} px-2 pt-2`}>
          <NavLinks items={nav} label={navLabel} root={home} />
        </div>
      </header>
    </>
  );
}
