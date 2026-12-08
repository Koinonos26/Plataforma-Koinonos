import type { Metadata } from "next";
import { Alert } from "@/shared/ui/alert";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { DosCaminos } from "@/modules/patient-portal/ui/dos-caminos";
import { quoteForPatient } from "@/modules/patient-portal/application/patient-service";
import { daysLeft, formatClp } from "@/modules/patient-portal/domain/quote";
import { withRlsContext } from "@/lib/db/rls";
import { d0Policy, plans, type PlanCode } from "@/config/koinonos.config";
import { enabledGateways } from "@/modules/payments/application/payment-service";
import { gatewaysForPlan } from "@/modules/payments/domain/payments";
import { CheckoutForm } from "@/modules/payments/ui/payment-launcher";

export const metadata: Metadata = { title: "Planes" };

const ALL: PlanCode[] = ["D0", "FONASA", "D1", "D2", "S1", "S2", "S3", "S4", "S5", "S6"];

/**
 * "Dos Caminos" dentro del portal: usa el último triaje del paciente (bloqueos
 * y recomendaciones) y aplica el abono D0 si está dentro de los 14 días.
 */
export default async function PlanesPage({ searchParams }: { searchParams: Promise<{ p?: string; plan?: string }> }) {
  const sp = await searchParams;
  const { ctx, patients, patient } = await portalContext(sp.p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;

  const triage = await withRlsContext(ctx, (tx) =>
    tx.triageSession.findFirst({
      where: { patientId: patient.id },
      orderBy: { completedAt: "desc" },
      select: { recommendedPlans: true, blockedPlans: true, checkoutBlocked: true, outcome: true },
    }),
  );
  const blocked = new Set(triage?.blockedPlans ?? []);
  const quotes = await quoteForPatient(ctx, patient.id, ALL.filter((c) => !blocked.has(c)));
  const byCode = Object.fromEntries(quotes.map((q) => [q.plan, q])) as Partial<Record<PlanCode, (typeof quotes)[number]>>;
  const d0 = quotes.find((q) => q.d0.reason === "OK");
  const highlighted = patient.insurance === "FONASA" ? "fonasa" : patient.insurance === "ISAPRE" ? "isapre" : "both";
  const recommended = ((triage?.recommendedPlans ?? []) as PlanCode[]).filter((c) => c in plans);
  if (sp.plan && sp.plan in plans && !recommended.includes(sp.plan as PlanCode)) recommended.unshift(sp.plan as PlanCode);

  const active = await withRlsContext(ctx, (tx) =>
    tx.carePlan.findMany({ where: { patientId: patient.id, status: "ACTIVE" }, select: { planCode: true } }),
  );
  const activeCodes = new Set(active.map((a) => a.planCode));
  const gatewaysByPlan = Object.fromEntries(
    await Promise.all(ALL.map(async (c) => [c, await enabledGateways(gatewaysForPlan(c))] as const)),
  ) as Record<PlanCode, Awaited<ReturnType<typeof enabledGateways>>>;
  const actionFor = (c: PlanCode) => {
    if (activeCodes.has(c)) return <p className="text-sm font-semibold">Plan activo. Revisa tus <a className="underline" href={`/portal/pagos?p=${patient.id}`}>pagos</a>.</p>;
    const def = plans[c];
    const alt = "alternative" in def && def.alternative ? def.alternative.label : undefined;
    return <CheckoutForm patientId={patient.id} plan={c} gateways={gatewaysByPlan[c]} alternativeLabel={alt} />;
  };

  if (triage?.checkoutBlocked) {
    return (
      <Alert tone="danger" title="Primero, tu seguridad">
        {triage.outcome === "SAFETY_REVIEW" ? "Antes de elegir un plan, un profesional de nuestro equipo quiere conversar contigo y te contactará a la brevedad." : "Tu triaje indicó que necesitas atención inmediata, por eso no mostramos planes en línea."} Si lo necesitas ahora, llama al <a className="underline" href="tel:*4141">*4141</a> o a Salud Responde <a className="underline" href="tel:6003607777">600 360 7777</a>.
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/planes" />
      <div>
        <h1 className="font-display text-3xl font-bold">Dos caminos para empezar</h1>
        <p className="mt-2 text-koinonos-primary/80">Elige según tu previsión. Todos los precios son totales y en pesos; si pagas en cuotas, no tienen interés.</p>
      </div>
      {d0?.d0.expiresAt && (
        <Alert tone="success" title={`Tu abono de ${formatClp(d0Policy.creditAmountClp)} está guardado hasta el ${d0.d0.expiresAt.toLocaleDateString("es-CL", { timeZone: "America/Santiago", day: "numeric", month: "long" })}`}>
          {(() => {
            const n = daysLeft(d0.d0.expiresAt);
            return `${n === 1 ? "Queda 1 día" : `Quedan ${n} días`}. Si contratas un plan antes de esa fecha, el valor de tu sesión exploratoria se descuenta completo. Después ya no se puede aplicar.`;
          })()}
        </Alert>
      )}
      {!triage && <Alert tone="info">Si haces el <a className="underline" href="/triaje">triaje</a>, te diremos qué plan se ajusta mejor a ti.</Alert>}
      <DosCaminos
        d0={blocked.has("D0") ? null : "D0"}
        fonasa={blocked.has("FONASA") ? [] : ["FONASA"]}
        isapre={ALL.filter((c) => c !== "D0" && c !== "FONASA" && !blocked.has(c))}
        highlighted={highlighted}
        recommended={recommended}
        quotes={byCode}
        actionFor={actionFor}
      />
      <p className="text-sm text-koinonos-primary/70">Pagas en línea con Webpay, Bci Pagos o Khipu. En los planes en cuotas puedes dejar el cobro automático a tu tarjeta (Oneclick). El total que ves es lo que pagas: no hay costos de inscripción y la suma de las cuotas es igual al total.</p>
    </div>
  );
}
