import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";

/** Barra superior con el símbolo oficial de KOINONOS. */
export function BrandHeader() {
  return (
    <header className="border-b border-koinonos-border bg-koinonos-surface">
      <nav className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3" aria-label="Principal">
        <Link href="/" className="flex items-center gap-3">
          <Image src={brand.symbolPath} alt={`${brand.name}, ${brand.tagline}`} width={44} height={44} priority />
          <span className="font-display text-lg font-bold tracking-wide">{brand.name}</span>
        </Link>
        <span className="hidden text-sm text-koinonos-secondary sm:inline">{brand.tagline}</span>
      </nav>
    </header>
  );
}
