"use client";
import { useMemo, useState } from "react";
import { cn } from "@/shared/lib/cn";
import { SECTIONS, TOURS, type CatalogEntry, type Tone, type TourId } from "./presentation-catalog";
import { ViewAsButton } from "./view-as-button";

export interface CatalogItem {
  local: string;
  ok: boolean;
  entry: CatalogEntry;
}

export const TONE_CLASS: Record<Tone, string> = {
  clinico: "bg-koinonos-tint-secondary text-[#156A70]",
  dorado: "bg-koinonos-tint-accent text-[#8A4B12]",
  azul: "bg-koinonos-tint-primary text-koinonos-primary",
  alerta: "bg-[#FDECEA] text-light-red",
  exito: "bg-[#E7F4EC] text-light-green",
  neutro: "bg-[#EEF2F5] text-koinonos-ink-soft",
};

/** Perfiles de rol (sin persona con nombre): el botón dice "Abrir perfil". */
const ROLE_PROFILES = new Set(["paciente1", "paciente2", "psicologa1", "psiquiatra-ij", "finanzas", "auditoria", "admin"]);

/** Catálogo del modo presentación: filtro por recorrido y tarjetas agrupadas por sección. */
export function PresentationCatalogView({ items, extras }: { items: CatalogItem[]; extras?: React.ReactNode }) {
  const [tour, setTour] = useState<TourId | "todos">("todos");
  const visible = useMemo(() => items.filter((i) => tour === "todos" || i.entry.tours.includes(tour)), [items, tour]);
  const sections = SECTIONS.map((s) => ({ ...s, items: visible.filter((i) => i.entry.section === s.id) })).filter((s) => s.items.length > 0);

  return (
    <>
      <div className="z-20 -mx-4 md:sticky md:top-0 border-b border-koinonos-border bg-koinonos-bg/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-koinonos-ink-soft">Recorridos guiados</span>
          <div role="group" aria-label="Filtrar por recorrido" className="flex flex-wrap gap-2">
            {TOURS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={tour === t.id}
                onClick={() => setTour(t.id)}
                className={cn(
                  "min-h-9 rounded-full border px-4 text-sm font-semibold transition-colors",
                  tour === t.id
                    ? "border-koinonos-primary bg-koinonos-primary text-white"
                    : "border-koinonos-border bg-white text-koinonos-primary hover:border-koinonos-secondary hover:text-[#156A70]",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <nav aria-label="Secciones" className="hidden flex-wrap md:flex gap-x-3 gap-y-1 text-sm xl:ml-auto">
            {sections.map((s) => (
              <a key={s.id} href={`#${s.id}`} className="font-medium text-koinonos-ink-soft underline-offset-4 hover:text-koinonos-primary hover:underline">
                {s.title.split(" (")[0]}
              </a>
            ))}
          </nav>
        </div>
      </div>

      <div className="mt-8 space-y-12">
        {sections.map((s) => (
          <section key={s.id} id={s.id} aria-labelledby={`${s.id}-titulo`} className="scroll-mt-24">
            <header className="mb-5 flex flex-wrap items-end justify-between gap-2 border-b border-koinonos-border pb-3">
              <div>
                <h2 id={`${s.id}-titulo`} className="font-display text-xl font-bold">{s.title}</h2>
                <p className="mt-1 text-sm text-koinonos-ink-soft">{s.description}</p>
              </div>
              <span className="text-sm tabular-nums text-koinonos-ink-soft">{s.items.length} {s.items.length === 1 ? "perfil" : "perfiles"}</span>
            </header>
            <ul className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
              {s.items.map((i) => (
                <li key={i.local} className="h-full">
                  <ProfileCard item={i} stripe={s.stripe} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {sections.length === 0 && <p className="text-koinonos-ink-soft">No hay perfiles en este recorrido.</p>}
        {tour === "todos" && extras}
      </div>
    </>
  );
}

function ProfileCard({ item, stripe }: { item: CatalogItem; stripe: string }) {
  const { entry: e } = item;
  return (
    <article className="k-card flex h-full flex-col justify-between overflow-hidden">
      <div className="h-[3px] w-full" style={{ backgroundColor: stripe }} aria-hidden />
      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-start gap-3">
          <span
            aria-hidden
            className="grid size-11 shrink-0 place-items-center rounded-full font-display text-sm font-bold text-white"
            style={{ backgroundColor: stripe === "#DE863A" ? "#0C3352" : stripe }}
          >
            {e.avatar}
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold leading-tight">{e.name}</h3>
            <p className="mt-0.5 truncate text-sm text-koinonos-ink-soft" title={e.role}>{e.role}</p>
          </div>
        </div>
        <span className={cn("mt-4 inline-flex w-fit items-center rounded-full px-2.5 py-1 text-xs font-semibold", TONE_CLASS[e.badge.tone])}>
          {e.badge.label}
        </span>
        <p className="mt-3 line-clamp-2 text-sm leading-relaxed text-koinonos-primary/85">{e.summary}</p>
        {e.features.length > 0 && (
          <ul aria-label="Funciones clave" className="mt-3 flex flex-wrap gap-1.5">
            {e.features.slice(0, 3).map((f) => (
              <li key={f} className="rounded-md border border-koinonos-border bg-koinonos-bg px-2 py-0.5 text-xs font-medium text-koinonos-ink-soft">{f}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-koinonos-line px-5 py-4">
        {item.ok ? (
          <ViewAsButton cuenta={item.local}>
            {ROLE_PROFILES.has(item.local) ? "Abrir perfil" : `Entrar como ${e.name}`} <span aria-hidden>→</span>
          </ViewAsButton>
        ) : (
          <span className="text-sm text-koinonos-ink-soft">No disponible en esta base.</span>
        )}
      </div>
    </article>
  );
}
