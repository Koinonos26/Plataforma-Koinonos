import type { Metadata } from "next";
import { BrandHeader } from "@/shared/ui/brand-header";
import { TriageWizard } from "@/modules/triage/ui/triage-wizard";
import { EntryChannel } from "@/modules/triage/domain/engine";
import { publicOrgBySlug } from "@/modules/institutions/application/institution-service";
import { channelForKind } from "@/modules/institutions/domain/origins";

export const metadata: Metadata = { title: "Triaje de bienestar" };

export const dynamic = "force-dynamic";

/** Acceso libre, por canal (/triaje?canal=CONVENIO_UNION) o por enlace de convenio (/c/<slug> → /triaje?institucion=<slug>). */
export default async function TriajePage({ searchParams }: { searchParams: Promise<{ canal?: string; institucion?: string }> }) {
  const sp = await searchParams;
  const org = await publicOrgBySlug(sp.institucion);
  const canal = org ? { success: true as const, data: channelForKind(org.kind) } : EntryChannel.safeParse(sp.canal);
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="px-4 py-8">
        <TriageWizard entryChannel={canal.success ? canal.data : "LIBRE"} institution={org ? { slug: sp.institucion!.trim().toLowerCase(), name: org.name } : undefined} />
        <aside className="mx-auto mt-6 max-w-2xl text-sm" aria-label="Ayuda inmediata">
          ¿Necesitas ayuda ahora? Llama al <a className="font-semibold underline" href="tel:*4141">*4141</a> (Prevención del Suicidio) o a{" "}
          <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a>.
        </aside>
      </main>
    </>
  );
}
