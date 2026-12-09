import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { fmtDate } from "@/shared/lib/format";
import { shareStatusHelp, shareStatusLabel } from "../domain/origins";
import type { InstitutionStatusRow } from "../application/institution-service";

/**
 * Portal institucional: estado de atención de las personas que lo
 * autorizaron. Solo tres estados; nada clínico.
 */
export function InstitutionStatusCard({ title, audience, rows, className }: {
  title: string;
  audience: "colegio" | "empresa";
  rows: InstitutionStatusRow[];
  className?: string;
}) {
  return (
    <Card className={className}>
      <CardTitle>{title} {rows.length > 0 && <Badge>{rows.length}</Badge>}</CardTitle>
      <CardDescription>
        Solo aparecen quienes {audience === "colegio" ? "(o su apoderado) " : ""}autorizaron {audience === "colegio" ? "al colegio" : "a la empresa"} a
        conocer su estado. Se informa uno de tres estados: hora agendada, en atención o alta. Nunca fechas, profesional ni contenido clínico.
        La persona puede retirar la autorización cuando quiera.
      </CardDescription>
      {rows.length === 0 ? <p className="mt-3">Por ahora nadie ha autorizado informar su estado.</p> : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">Nombre</th><th className="py-2 pr-3">Estado</th><th className="py-2">Autorizado desde</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.shareId} className="border-b border-koinonos-border">
                  <td className="py-2 pr-3 font-semibold">{r.fullName}</td>
                  <td className="py-2 pr-3"><Badge>{shareStatusLabel[r.status]}</Badge> <span className="text-koinonos-ink-soft">{shareStatusHelp[r.status]}</span></td>
                  <td className="py-2">{fmtDate(r.grantedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
