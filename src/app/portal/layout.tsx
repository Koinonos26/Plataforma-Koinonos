import Link from "next/link";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { AppHeader } from "@/shared/ui/app-header";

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
      <AppHeader home="/portal" area="Mi espacio" userName={s?.name.split(" ")[0]} nav={[...nav]} navLabel="Portal" width="max-w-5xl" />
      <main id="contenido" className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-5xl border-t border-koinonos-line px-4 py-6 text-sm text-koinonos-ink-soft">
        <Link className="font-semibold underline" href="/ayuda">Necesito ayuda</Link> · En una emergencia: <a className="font-semibold underline" href="tel:*4141">*4141</a> · <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a> · Urgencias <a className="font-semibold underline" href="tel:131">131</a>
      </footer>
    </>
  );
}
