import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { campaignReport, getCampaign, IdokError } from "@/modules/org-idok/application/idok-service";
import { bandLabel, blockLabel, calibrationNote, idokBlocks, type Band } from "@/modules/org-idok/domain/idok";
import { idok42 } from "@/config/koinonos.config";
import { RotateTokenButton, UnitMergeForm } from "@/modules/org-idok/ui/org-forms";
import { suggestActions } from "@/modules/org-idok/domain/suggestions";
import { SuggestionsCard } from "@/modules/org-idok/ui/suggestions-card";
import { bagSummary } from "@/modules/pastoral-pae/application/bag-service";
import { enabledPrograms } from "@/modules/ola1/application/programs-service";

export const metadata: Metadata = { title: "Encuesta IDOK-42" };

const tone: Record<Band, string> = { VERDE: "bg-green-50", AMARILLO: "bg-amber-50", ROJO: "bg-red-50 font-semibold" };
const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "long", year: "numeric" });

export default async function CampanaPage({ params }: { params: Promise<{ campaignId: string }> }) {
  const s = await getSession();
  const { campaignId } = await params;
  if (!s) redirect(`/ingresar?next=/institucional/organizaciones/campanas/${campaignId}`);
  const ctx = { userId: s.sub, role: s.role };
  const c = await getCampaign(ctx, campaignId).catch((e) => { if (e instanceof IdokError) notFound(); throw e; });
  const staff = c.qrToken !== null;
  const report = await campaignReport(ctx, campaignId).catch((e) => (e instanceof IdokError ? e.message : Promise.reject(e)));
  const url = c.qrToken ? `${process.env.APP_URL ?? ""}/e/${c.qrToken}` : null;
  let suggestions = null;
  if (typeof report !== "string" && report.groups.length > 0) {
    const [bags, programs] = await Promise.all([bagSummary(ctx, c.clientId).catch(() => []), enabledPrograms()]);
    const today = new Date().toISOString().slice(0, 10);
    const bagCreditsLeft = bags.filter((b) => b.validUntil >= today).reduce((a, b) => a + b.creditsLeft, 0);
    suggestions = suggestActions(report.groups, { bagCreditsLeft, programs });
  }

  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/institucional/organizaciones">← Organizaciones</Link></p>
      <header className="space-y-1">
        <h1 className="font-display text-3xl font-bold">{c.title}</h1>
        <p>{c.clientName} · {fmt(c.opensOn)} al {fmt(c.closesOn)} · <Badge>{c.status === "ABIERTA" ? "Abierta" : c.status === "CERRADA" ? "Cerrada" : "Programada"}</Badge></p>
        <p>{c.responses} respuestas en total · Instrumento {c.instrumentVersion}</p>
      </header>

      {c.calibrationStatus === "PROVISIONAL" && (
        <Alert tone="warning" title="Nota técnica">{calibrationNote(idok42.bands.calibrationMinN)}.</Alert>
      )}

      {staff && url && (
        <Card>
          <CardTitle>QR &quot;Right On Site&quot;</CardTitle>
          <CardDescription>Imprime el afiche y ubícalo donde las personas trabajan. El QR no identifica a quien responde.</CardDescription>
          <div className="mt-4 flex flex-wrap items-start gap-6">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/institucional/organizaciones/campanas/${c.id}/qr`} alt={`Código QR de la encuesta ${c.title}`} width={220} height={220} className="rounded border border-koinonos-border bg-white" />
            <div className="space-y-3">
              <p className="break-all font-mono text-sm">{url}</p>
              <p><a className="font-semibold underline" href={`/api/institucional/organizaciones/campanas/${c.id}/qr`} download="idok-qr.svg">Descargar SVG</a></p>
              <RotateTokenButton campaignId={c.id} />
            </div>
          </div>
        </Card>
      )}

      <Card>
        <CardTitle>Resultados</CardTitle>
        <CardDescription>Promedios en escala 1 a 5 con los ítems invertidos ya corregidos. Solo grupos y bloques con 5 o más personas.</CardDescription>
        {typeof report === "string" ? <Alert tone="info" className="mt-4">{report}</Alert>
          : report.groups.length === 0 ? <Alert tone="info" className="mt-4">Todavía no hay 5 respuestas: el informe se muestra cuando se alcanza ese mínimo.</Alert>
          : (
            <>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Promedio por grupo y bloque</caption>
                  <thead>
                    <tr className="border-b border-koinonos-border">
                      <th className="py-2 pr-3">Grupo</th><th className="py-2 pr-3">n</th>
                      {idokBlocks.map((b) => <th key={b} className="py-2 pr-3">{blockLabel[b]}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {report.groups.map((g) => (
                      <tr key={g.label} className="border-b border-koinonos-border">
                        <th scope="row" className="py-2 pr-3 font-semibold">{g.label}{g.mergedUnits > 1 && g.label !== "Total" ? ` (${g.mergedUnits} unidades)` : ""}</th>
                        <td className="py-2 pr-3">{g.respondents}</td>
                        {idokBlocks.map((b) => {
                          const v = g.blocks[b];
                          return <td key={b} className={`py-2 pr-3 ${v ? tone[v.band] : ""}`}>{v ? `${v.mean.toFixed(2).replace(".", ",")} · ${bandLabel[v.band]}` : "—"}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-sm">
                &quot;—&quot;: el bloque no aplica o lo respondieron menos de 5 personas del grupo. Agotamiento y Rumor/Ley Karin: un valor más alto es peor;
                en los demás bloques, más alto es mejor; para la banda se usa el puntaje orientado a riesgo. Cortes de esta campaña:{" "}
                {report.thresholds.cuts.map((t) => `${bandLabel[t.band]} ${t.min.toFixed(1).replace(".", ",")}–${t.max.toFixed(1).replace(".", ",")}`).join(" · ")}
                {report.calibrationStatus === "PROVISIONAL" ? " (provisorios)." : " (calibrados)."}
              </p>
              {report.proof && <p className="mt-2 text-sm">Prueba de k-anonimato: el grupo más pequeño informado tiene {report.proof.min_group ?? "—"} personas ({report.proof.compliant ? "cumple k ≥ 5" : "no cumple"}).</p>}
            </>
          )}
      </Card>

      {suggestions && <SuggestionsCard items={suggestions} supportEmail={process.env.SUPPORT_EMAIL ?? null} />}

      {staff && c.units.length > 1 && (
        <Card>
          <CardTitle>Fusión de unidades</CardTitle>
          <CardDescription>Define con qué unidad se informa un área pequeña. Si no defines nada, se agrupa en &quot;Otras unidades (fusionadas)&quot;.</CardDescription>
          <div className="mt-4"><UnitMergeForm campaignId={c.id} units={c.units} /></div>
        </Card>
      )}
    </div>
  );
}
