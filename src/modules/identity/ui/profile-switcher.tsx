"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { api, messageFor } from "@/shared/lib/api";
import { ViewAsButton } from "./view-as-button";

export interface SwitcherGroup {
  title: string;
  options: { local: string; name: string; role: string }[];
}

/**
 * Contenido de la barra del modo presentación: perfil activo, selector rápido
 * para cambiar de perfil sin pasar por el catálogo y regreso al catálogo.
 * En el propio catálogo se oculta, porque esa página ya tiene su encabezado.
 */
export function ProfileSwitcher({ activeName, ownerName, groups }: { activeName: string; ownerName: string | null; groups: SwitcherGroup[] }) {
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (pathname === "/presentacion") return null;

  async function change(cuenta: string) {
    if (!cuenta) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ next: string }>("/api/demo/ver-como", { body: { cuenta } });
      window.location.assign(r.next);
    } catch (e) {
      setError(messageFor(e));
      setBusy(false);
    }
  }

  return (
    <div className="sticky top-0 z-50 border-b-2 border-koinonos-accent bg-koinonos-primary text-sm text-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-1.5">
        <span className="inline-flex items-center gap-2">
          <span className="rounded bg-koinonos-accent px-1.5 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wider text-koinonos-primary">Demo</span>
          <span className="text-white/75">Perfil activo:</span>
          <strong className="font-semibold">{activeName}</strong>
        </span>
        <label className="inline-flex items-center gap-2">
          <span className="sr-only sm:not-sr-only sm:text-white/75">Cambiar perfil</span>
          <select
            aria-label="Cambiar perfil"
            disabled={busy}
            defaultValue=""
            onChange={(e) => change(e.target.value)}
            className="h-8 max-w-[16rem] rounded-md border border-white/25 bg-white/10 px-2 text-sm text-white focus:bg-koinonos-primary disabled:opacity-60 [&_option]:text-koinonos-primary [&_optgroup]:text-koinonos-primary"
          >
            <option value="" disabled>{busy ? "Cambiando…" : "Elegir perfil…"}</option>
            {groups.map((g) => (
              <optgroup key={g.title} label={g.title}>
                {g.options.map((o) => (
                  <option key={o.local} value={o.local}>{o.name} · {o.role}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {error && <span role="alert" className="font-semibold text-[#FFB4A8]">{error}</span>}
        <div className="ml-auto flex items-center gap-2">
          <Link href="/presentacion" className="inline-flex h-8 items-center rounded-md bg-white px-3 font-semibold text-koinonos-primary hover:bg-koinonos-tint-accent">
            Volver al catálogo
          </Link>
          {ownerName && (
            <span className="[&_button]:min-h-8 [&_button]:border-white/30 [&_button]:bg-transparent [&_button]:text-white [&_button:hover]:bg-white/10">
              <ViewAsButton cuenta="propia" variant="ghost">Salir de la demo</ViewAsButton>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
