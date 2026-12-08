import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { LogoutButton } from "@/modules/patient-portal/ui/logout-button";

export default async function InstitucionalLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  return (
    <>
      <a href="#contenido" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:p-2">
        Saltar al contenido
      </a>
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/institucional" className="flex items-center gap-3">
            <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
            <span className="font-display text-lg font-bold">{brand.name} · Portal institucional</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {s && <span className="hidden sm:inline">{s.name}</span>}
            <LogoutButton />
          </div>
        </div>
      </header>
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </>
  );
}
