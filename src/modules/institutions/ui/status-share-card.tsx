import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Badge } from "@/shared/ui/badge";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { fmtDate } from "@/shared/lib/format";
import { orgKindLabel, shareConsentText, type OrgKind } from "../domain/origins";
import type { MyShare } from "../application/institution-service";

/**
 * Portal del paciente: autorizar que el colegio o el empleador por el que
 * llegó vea su estado de atención. Se muestra solo si hay instituciones
 * vinculadas a la ficha.
 */
export function StatusShareCard({ patientId, isSelf, shares }: { patientId: string; isSelf: boolean; shares: MyShare[] }) {
  if (shares.length === 0) return null;
  return (
    <Card>
      <CardTitle>{isSelf ? "Avisar a tu institución" : "Avisar a su institución"}</CardTitle>
      <CardDescription>
        {isSelf ? "Llegaste" : "Llegó"} a Koinonos por {shares.length === 1 ? "esta institución" : "estas instituciones"}.
        Si quieres, puede saber si {isSelf ? "tienes" : "tiene"} hora, si {isSelf ? "estás" : "está"} en atención o si {isSelf ? "terminaste" : "terminó"} el proceso. Por defecto no ve nada.
      </CardDescription>
      <ul className="mt-4 space-y-4">
        {shares.map((s) => (
          <li key={s.orgId} className="rounded-lg border border-koinonos-border p-4">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{s.orgName}</span>
              <Badge>{orgKindLabel[s.orgKind as OrgKind] ?? s.orgKind}</Badge>
              {s.shared ? <Badge>Autorizado{s.grantedAt ? ` el ${fmtDate(s.grantedAt)}` : ""}</Badge> : <span className="text-sm">No autorizado</span>}
            </p>
            <p className="mt-2 text-sm">{shareConsentText(s.orgName, isSelf)}</p>
            <div className="mt-3">
              {s.shared ? (
                <ActionButton path="/api/portal/estado-institucion" body={{ patientId, orgId: s.orgId, share: false }}
                  label="Retirar autorización" variant="ghost" confirm={`¿Dejar de informar a ${s.orgName}?`} />
              ) : (
                <ActionButton path="/api/portal/estado-institucion" body={{ patientId, orgId: s.orgId, share: true }}
                  label={`Autorizar a ${s.orgName}`} confirm="¿Autorizas compartir solo el estado?" />
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
