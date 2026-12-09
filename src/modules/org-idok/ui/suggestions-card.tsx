import type { Route } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { blockLabel } from "../domain/idok";
import type { Suggestion } from "../domain/suggestions";

/** Acciones del catálogo sugeridas a partir del reporte IDOK-42. */
export function SuggestionsCard({ items, supportEmail }: { items: Suggestion[]; supportEmail: string | null }) {
  return (
    <Card>
      <CardTitle>Acciones sugeridas</CardTitle>
      <CardDescription>
        A partir de los bloques en rojo y amarillo de este reporte. Son una orientación para conversar con el equipo Koinonos,
        no un diagnóstico de personas: se basan solo en los grupos de 5 o más que ya ves arriba. Reglas provisorias.
      </CardDescription>
      {items.length === 0 ? <p className="mt-3">Todos los bloques están en verde: no hay acciones sugeridas. Conviene repetir la encuesta en 12 meses.</p> : (
        <ul className="mt-4 space-y-4">
          {items.map((s) => (
            <li key={`${s.action.code}-${s.blocks.join()}`} className="rounded-lg border border-koinonos-border p-4">
              <p className="flex flex-wrap items-center gap-2">
                <span className={`rounded px-2 py-0.5 text-sm font-semibold ${s.band === "ROJO" ? "bg-red-50 text-light-red" : "bg-amber-50"}`}>{s.band === "ROJO" ? "Rojo" : "Amarillo"}</span>
                <span className="font-semibold">{s.action.title}</span>
              </p>
              <p className="mt-1 text-sm text-koinonos-ink-soft">
                Por {s.blocks.map((b) => blockLabel[b]).join(", ")} en {s.groups.join(", ")}.
              </p>
              <p className="mt-2">{s.action.what}</p>
              <p className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                {s.action.price ? <Badge>{s.action.price}</Badge> : <Badge>A cotizar</Badge>}
                {s.action.href ? (
                  <Link className="font-semibold underline" href={s.action.href as Route}>Ir a pedirlo →</Link>
                ) : supportEmail ? (
                  <a className="font-semibold underline" href={`mailto:${supportEmail}?subject=${encodeURIComponent(`Consulta: ${s.action.title}`)}`}>Consultar a Koinonos →</a>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
