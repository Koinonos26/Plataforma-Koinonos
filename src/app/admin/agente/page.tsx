import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/shared/ui/badge";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { listRuns } from "@/modules/agent/application/daily-report";
import { configuredModel } from "@/modules/agent/infrastructure/model";
import { ReportView } from "@/modules/agent/ui/report-view";

export const metadata: Metadata = { title: "Agente de gestión" };

const statusText: Record<string, string> = { OK: "Redactado con IA", FALLBACK: "Informe automático", FAILED: "Falló" };
const noteText: Record<string, string> = {
  SIN_MODELO: "No hay modelo de IA configurado: se usó el informe automático.",
  DESCARTADO_PII_PATTERN: "La respuesta de la IA traía algo con forma de dato personal y se descartó.",
  DESCARTADO_FORMAT: "La respuesta de la IA no tenía el formato pedido y se descartó.",
  DESCARTADO_EMPTY: "La IA respondió vacío.",
  MODELO_REFUSAL: "La IA no respondió esta vez.",
};

export default async function AgentePage() {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/admin/agente");
  if (!can(s.role, "admin.users")) redirect("/");
  const runs = await listRuns({ userId: s.sub, role: s.role });
  const model = configuredModel();
  const [latest, ...older] = runs;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold">Agente de gestión</h1>
          <p className="mt-1 text-sm">
            Etapa 1: cada mañana a las 08:00 revisa agenda, cobros, incidencias y procesos, y deja este informe. Solo lee datos administrativos;
            no ve contenido clínico ni contacta a nadie. Modelo: {model ? model.name : "sin IA (informe automático)"}.
          </p>
        </div>
        <ActionButton path="/api/admin/agente" label="Generar ahora" />
      </div>

      {!latest ? (
        <Card><CardTitle>Aún no hay informes</CardTitle><CardDescription>Usa “Generar ahora” o espera la revisión de las 08:00.</CardDescription></Card>
      ) : (
        <Card>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <Badge>{statusText[latest.status] ?? latest.status}</Badge>
            <span>{fmtDateTime(latest.finishedAt)}</span>
            {latest.requestedBy && <span>· pedido desde esta página</span>}
          </div>
          {latest.note && noteText[latest.note] && <p className="mb-3 text-sm">{noteText[latest.note]}</p>}
          <ReportView md={latest.reportMd ?? ""} />
        </Card>
      )}

      {older.length > 0 && (
        <Card>
          <CardTitle>Informes anteriores</CardTitle>
          <ul className="mt-3 space-y-2">
            {older.map((r) => (
              <li key={r.id}>
                <details className="rounded-[0.625rem] border border-koinonos-border p-3">
                  <summary className="cursor-pointer text-sm">
                    {fmtDateTime(r.finishedAt)} · {statusText[r.status] ?? r.status}
                    {r.inputTokens != null && r.outputTokens != null ? ` · ${(r.inputTokens + r.outputTokens).toLocaleString("es-CL")} tokens` : ""}
                  </summary>
                  <div className="mt-3"><ReportView md={r.reportMd ?? ""} /></div>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
