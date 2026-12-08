import type { Metadata } from "next";
import { BrandHeader } from "@/shared/ui/brand-header";
import { TriageWizard } from "@/modules/triage/ui/triage-wizard";
import { EntryChannel } from "@/modules/triage/domain/engine";

export const metadata: Metadata = { title: "Triaje de bienestar" };

/** Acceso libre o por enlace de convenio: /triaje?canal=CONVENIO_UNION */
export default async function TriajePage({ searchParams }: { searchParams: Promise<{ canal?: string }> }) {
  const canal = EntryChannel.safeParse((await searchParams).canal);
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="px-4 py-8">
        <TriageWizard entryChannel={canal.success ? canal.data : "LIBRE"} />
        <aside className="mx-auto mt-6 max-w-2xl text-sm" aria-label="Ayuda inmediata">
          ¿Necesitas ayuda ahora? Llama al <a className="font-semibold underline" href="tel:*4141">*4141</a> (Prevención del Suicidio) o a{" "}
          <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a>.
        </aside>
      </main>
    </>
  );
}
