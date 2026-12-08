import type { Metadata } from "next";
import { brand } from "@/config/koinonos.config";
import { BrandHeader } from "@/shared/ui/brand-header";

export const metadata: Metadata = { title: "Sistema de diseño" };

const swatches = [
  { name: "Azul Profundo (primario)", hex: brand.colors.primary, cls: "bg-koinonos-primary text-white" },
  { name: "Turquesa Clínico (secundario)", hex: brand.colors.secondary, cls: "bg-koinonos-secondary text-white" },
  { name: "Dorado Propósito (acento)", hex: brand.colors.accent, cls: "bg-koinonos-accent text-koinonos-primary" },
  { name: "Fondo", hex: brand.colors.background, cls: "bg-koinonos-bg" },
  { name: "Tinte turquesa", hex: brand.colors.tintSecondary, cls: "bg-koinonos-tint-secondary" },
  { name: "Tinte dorado", hex: brand.colors.tintAccent, cls: "bg-koinonos-tint-accent" },
] as const;

const lights = [
  { label: "Verde", cls: "bg-light-green" },
  { label: "Amarillo", cls: "bg-light-yellow" },
  { label: "Naranjo", cls: "bg-light-orange" },
  { label: "Rojo", cls: "bg-light-red" },
] as const;

/** Página de referencia del sistema de diseño para el equipo. */
export default function DesignPage() {
  return (
    <>
      <BrandHeader />
      <main className="mx-auto max-w-5xl px-4 py-10">
        <h1 className="text-3xl font-bold">Sistema de diseño KOINONOS</h1>

        <section className="mt-8" aria-labelledby="colores">
          <h2 id="colores" className="text-xl font-semibold">Colores</h2>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {swatches.map((s) => (
              <li key={s.hex} className="k-card overflow-hidden">
                <div className={`h-20 ${s.cls} flex items-end p-2 text-sm font-semibold`}>{s.hex}</div>
                <p className="p-3 text-sm">{s.name}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-10" aria-labelledby="botones">
          <h2 id="botones" className="text-xl font-semibold">Botones</h2>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" className="k-btn k-btn-primary">Agendar sesión</button>
            <button type="button" className="k-btn k-btn-cta">Comenzar con la Puerta D0</button>
            <button type="button" className="k-btn k-btn-ghost">Ver más tarde</button>
          </div>
        </section>

        <section className="mt-10" aria-labelledby="semaforo">
          <h2 id="semaforo" className="text-xl font-semibold">Semáforo de bienestar</h2>
          <div className="mt-4 flex gap-3">
            {lights.map((l) => (
              <span key={l.label} className={`rounded-full px-4 py-2 text-sm font-semibold text-white ${l.cls}`}>{l.label}</span>
            ))}
          </div>
        </section>

        <section className="k-card mt-10 bg-koinonos-tint-secondary p-6" aria-labelledby="tono">
          <h2 id="tono" className="text-xl font-semibold">Tono de voz</h2>
          <p className="mt-2">
            Cálido y respetuoso. Decimos “te acompañamos” en lugar de “ingrese sus datos”. Explicamos los términos clínicos
            la primera vez que aparecen y nunca mostramos un error donde cabe una orientación.
          </p>
        </section>
      </main>
    </>
  );
}
