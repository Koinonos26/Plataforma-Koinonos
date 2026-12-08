import Image from "next/image";
import { brand } from "@/config/koinonos.config";

export default function SalaLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <Image src={brand.symbolPath} alt="" width={32} height={32} priority />
          <span className="font-display font-bold">{brand.name} · Videoconsulta</span>
        </div>
      </header>
      <main id="contenido" className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 text-sm">
        ¿Una emergencia? Llama al <a className="font-semibold underline" href="tel:131">131</a> o a <a className="font-semibold underline" href="tel:*4141">*4141</a>.
      </footer>
    </>
  );
}
