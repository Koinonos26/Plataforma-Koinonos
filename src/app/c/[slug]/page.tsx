import type { Metadata } from "next";
import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { publicOrgBySlug } from "@/modules/institutions/application/institution-service";
import { audienceText } from "@/modules/institutions/domain/origins";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Convenio de bienestar" };

/**
 * Enlace de convenio de una institución (colegio, empresa, universidad o
 * campo). Lleva al tamizaje con el origen marcado. La institución no recibe
 * ningún dato de quien entra por aquí.
 */
export default async function ConvenioPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const org = await publicOrgBySlug(slug);
  if (!org) notFound();
  const href = `/triaje?institucion=${encodeURIComponent(slug.trim().toLowerCase())}` as Route;

  return (
    <>
      <BrandHeader />
      <main id="contenido" className="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <p className="text-sm font-semibold uppercase tracking-wide text-koinonos-secondary">Convenio de bienestar</p>
        <h1 className="font-display text-3xl font-bold">{org.name}</h1>
        <p className="text-lg">{audienceText(org.kind)} Koinonos ofrece evaluación y atención en salud mental con profesionales acreditados.</p>

        <Card>
          <CardTitle>Empieza por un tamizaje breve</CardTitle>
          <CardDescription>Unas 19 preguntas, entre 5 y 8 minutos. Al final te sugerimos el plan que mejor se ajusta a ti.</CardDescription>
          <div className="mt-5"><Link className="k-btn k-btn-cta" href={href}>Comenzar tamizaje</Link></div>
        </Card>

        <Card>
          <CardTitle>Tu privacidad</CardTitle>
          <ul className="mt-3 list-disc space-y-2 pl-5">
            <li>{org.name} no sabe quién entra por este enlace ni ve tus respuestas.</li>
            <li>Solo el equipo clínico que te atienda ve tu información, y cada acceso queda registrado.</li>
            <li>Si en algún momento quieres que tu institución sepa algo de tu proceso, te lo preguntaremos antes y podrás decir que no.</li>
          </ul>
        </Card>

        <aside className="text-sm" aria-label="Ayuda inmediata">
          ¿Necesitas ayuda ahora? Llama al <a className="font-semibold underline" href="tel:*4141">*4141</a> (Prevención del Suicidio) o a{" "}
          <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a>.
        </aside>
      </main>
    </>
  );
}
