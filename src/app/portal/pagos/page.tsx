import type { Metadata } from "next";
import { Alert } from "@/shared/ui/alert";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { formatClp } from "@/modules/patient-portal/domain/quote";
import { enabledGateways, myCard, myPayments } from "@/modules/payments/application/payment-service";
import { gatewaysForInstallment } from "@/modules/payments/domain/payments";
import { CardActions, PayInstallmentButton, gatewayText } from "@/modules/payments/ui/payment-launcher";
import { plans, type PlanCode } from "@/config/koinonos.config";

export const metadata: Metadata = { title: "Pagos" };

const RESULT: Record<string, { tone: "success" | "danger" | "info" | "warning"; title: string; text: string }> = {
  ok: { tone: "success", title: "Pago recibido", text: "Tu plan quedó activo. Ya puedes agendar tus sesiones." },
  rechazado: { tone: "danger", title: "El pago no se completó", text: "El banco rechazó el pago. Revisa el cupo o elige otro medio." },
  anulado: { tone: "warning", title: "Pago anulado", text: "Cancelaste el pago. Puedes intentarlo de nuevo cuando quieras." },
  pendiente: { tone: "info", title: "Pago en verificación", text: "Te avisaremos apenas la pasarela confirme la transferencia." },
  revisar: { tone: "warning", title: "Estamos verificando tu pago", text: "Si se descontó dinero de tu cuenta, lo veremos en unos minutos. No pagues de nuevo." },
  "tarjeta-ok": { tone: "success", title: "Tarjeta inscrita", text: "Cobraremos cada cuota en su fecha de vencimiento." },
  "tarjeta-rechazada": { tone: "danger", title: "No pudimos inscribir la tarjeta", text: "Intenta con otra tarjeta o paga cada cuota con Webpay o Khipu." },
};

const STATUS: Record<string, string> = {
  PENDING: "Pendiente",
  AUTHORIZED: "Autorizado",
  PAID: "Pagado",
  FAILED: "Rechazado",
  REFUNDED: "Devuelto",
  REVERSED: "Anulado",
};

export default async function PagosPage({ searchParams }: { searchParams: Promise<{ p?: string; resultado?: string }> }) {
  const sp = await searchParams;
  const { ctx, patients, patient } = await portalContext(sp.p);
  const result = sp.resultado ? RESULT[sp.resultado] : undefined;
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;

  const [rows, card] = await Promise.all([myPayments(ctx, patient.id), myCard(ctx)]);
  const installmentsByPlan = new Map<string, number>();
  for (const r of rows) installmentsByPlan.set(r.carePlanId, Math.max(installmentsByPlan.get(r.carePlanId) ?? 0, r.installmentNo));
  const manual = await enabledGateways(gatewaysForInstallment(2).filter((g) => g !== "ONECLICK"));
  const hasPat = rows.some((r) => r.gateway === "ONECLICK" && r.status !== "PAID");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Santiago" });

  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/pagos" />
      <h1 className="font-display text-3xl font-bold">Pagos</h1>
      {result && <Alert tone={result.tone} title={result.title}>{result.text}</Alert>}

      <section className="k-card p-5" aria-labelledby="mis-cuotas">
        <h2 id="mis-cuotas" className="font-display text-xl font-bold">Tus cuotas</h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-sm">Aún no contratas un plan. Revisa los <a className="underline" href={`/portal/planes?p=${patient.id}`}>planes disponibles</a>.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left"><th className="py-2 pr-3">Plan</th><th className="pr-3">Cuota</th><th className="pr-3">Monto</th><th className="pr-3">Vence</th><th className="pr-3">Estado</th><th>Acción</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const total = installmentsByPlan.get(r.carePlanId) ?? 1;
                  const payable = r.status === "FAILED" || (r.status === "PENDING" && r.gateway !== "ONECLICK") || (r.status === "PENDING" && r.gateway === "ONECLICK" && !card && (r.dueOn ?? today) <= today);
                  return (
                    <tr key={r.id} className="border-t border-koinonos-border align-top">
                      <td className="py-2 pr-3">{plans[r.planCode as PlanCode]?.name ?? r.planCode}</td>
                      <td className="pr-3">{r.installmentNo} de {total}</td>
                      <td className="pr-3">{formatClp(r.amountClp)}{r.refundedClp > 0 && <span className="block text-xs">Devuelto {formatClp(r.refundedClp)}</span>}</td>
                      <td className="pr-3">{r.dueOn ? new Date(`${r.dueOn}T12:00:00Z`).toLocaleDateString("es-CL", { day: "numeric", month: "short", year: "numeric" }) : "—"}</td>
                      <td className="pr-3">
                        {STATUS[r.status] ?? r.status}
                        <span className="block text-xs text-koinonos-primary/70">{gatewayText[r.gateway as keyof typeof gatewayText] ?? r.gateway}</span>
                      </td>
                      <td className="py-2">{payable ? <PayInstallmentButton paymentId={r.id} gateways={manual} /> : r.status === "PENDING" && r.gateway === "ONECLICK" ? <span className="text-xs">Se cobra automáticamente</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="k-card p-5" aria-labelledby="mi-tarjeta">
        <h2 id="mi-tarjeta" className="font-display text-xl font-bold">Cobro automático de cuotas</h2>
        <p className="mt-1 text-sm">
          {card
            ? `Tarjeta ${card.cardType ?? ""} terminada en ${card.last4 ?? "····"}. Si un cobro falla, lo reintentamos al día siguiente, a los 3 días y a los 7 días, y te avisamos.`
            : "Inscribe una tarjeta en Transbank (Oneclick) y cobraremos cada cuota en su fecha. Koinonos no guarda los datos de tu tarjeta."}
        </p>
        {hasPat && !card && <Alert tone="warning">Tienes cuotas con cobro automático y ninguna tarjeta inscrita.</Alert>}
        <div className="mt-3"><CardActions cardId={card?.id ?? null} /></div>
      </section>
      <p className="text-xs text-koinonos-primary/70">Por cada sesión realizada emitimos una boleta exenta que puedes presentar a tu Isapre. Si pagas con Khipu, la confirmación puede tardar unos minutos.</p>
    </div>
  );
}
