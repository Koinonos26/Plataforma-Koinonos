import Link from "next/link";
import { BrandHeader } from "@/shared/ui/brand-header";

/**
 * Portada. El Portal Paciente (triaje, ingreso y registro) está disponible
 * desde la Fase 2; los portales clínico e institucional llegan en las fases 3 y 4.
 */
export default function Home() {
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-3xl font-bold">Te acompañamos a dar el siguiente paso</h1>
        <p className="mt-3 text-lg text-koinonos-primary/80">
          Un equipo de psicología, psiquiatría y Medicina del Estilo de Vida que trabaja contigo y con tu familia.
        </p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          <Link href="/triaje" className="k-btn k-btn-cta">Comenzar mi triaje (5 min)</Link>
          <Link href="/ingresar" className="k-btn k-btn-ghost">Ingresar</Link>
        </div>
        <aside className="k-card mt-10 p-5" aria-label="Ayuda inmediata">
          <h2 className="text-lg font-semibold">¿Necesitas ayuda ahora?</h2>
          <p className="mt-1">
            Llama a la Línea de Prevención del Suicidio <a className="font-semibold underline" href="tel:*4141">*4141</a> o a Salud
            Responde <a className="font-semibold underline" href="tel:6003607777">600 360 7777</a>.
          </p>
        </aside>
      </main>
    </>
  );
}
