import { plans, type PlanCode } from "@/config/koinonos.config";
import { formatClp, quotePlan, type PlanQuote } from "../domain/quote";
import { Badge } from "@/shared/ui/badge";
import { cn } from "@/shared/lib/cn";

/** Tarjeta de un plan con precio, cuotas y abono D0 (si corresponde). */
export function PlanCard({ quote, recommended, action }: { quote: PlanQuote; recommended?: boolean; action?: React.ReactNode }) {
  const p = plans[quote.plan];
  const cuotas = quote.installments;
  return (
    <article
      className={cn("k-card flex flex-col p-5", recommended && "border-2 border-koinonos-secondary")}
      aria-labelledby={`plan-${quote.plan}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-koinonos-secondary">{quote.plan === "FONASA" ? "Plan Fonasa" : `Plan ${quote.plan}`}</span>
        {recommended && <Badge>Recomendado para ti</Badge>}
      </div>
      <h3 id={`plan-${quote.plan}`} className="mt-1 font-display text-lg font-bold">{p.name}</h3>
      <p className="mt-1 text-sm text-koinonos-primary/80">{p.description}</p>
      <dl className="mt-4 space-y-1 text-sm">
        <div className="flex justify-between"><dt>{quote.sessions} sesiones · vigencia {quote.validityDays} días</dt></div>
        {quote.discountClp > 0 && (
          <div className="flex justify-between">
            <dt>Valor lista</dt>
            <dd><s aria-label={`Valor lista ${formatClp(quote.listPriceClp)}`}>{formatClp(quote.listPriceClp)}</s> <span className="font-semibold">−{quote.discountPct.toLocaleString("es-CL")} %</span></dd>
          </div>
        )}
        {quote.d0CreditClp > 0 && (
          <div className="flex justify-between text-light-green">
            <dt>Abono Puerta D0</dt><dd className="font-semibold">−{formatClp(quote.d0CreditClp)}</dd>
          </div>
        )}
      </dl>
      <p className="mt-3">
        <span className="font-display text-2xl font-bold">{formatClp(quote.netPriceClp)}</span>
        {cuotas.length > 1 && (
          <span className="block text-sm">
            en {cuotas.length} cuotas de {formatClp(cuotas[0]!)}
            {cuotas[cuotas.length - 1] !== cuotas[0] && ` (última de ${formatClp(cuotas[cuotas.length - 1]!)})`}
          </span>
        )}
      </p>
      {quote.plan !== "FONASA" && quote.plan !== "D0" && (
        <p className="mt-2 text-xs text-koinonos-primary/70">Boletas exentas reembolsables en tu Isapre por {formatClp(quote.reimbursableBoletasClp)}.</p>
      )}
      {action && <div className="mt-auto pt-4">{action}</div>}
    </article>
  );
}

/**
 * "Dos Caminos de Acceso": Puerta D0 + Camino 1 (Fonasa) + Camino 2 (Isapre).
 * Siempre se muestran ambos caminos; se destaca el que calza con la previsión.
 */
export function DosCaminos({
  d0, fonasa, isapre, highlighted, recommended, quotes, actionFor,
}: {
  d0: PlanCode | null;
  fonasa: PlanCode[];
  isapre: PlanCode[];
  highlighted: "fonasa" | "isapre" | "both";
  recommended: PlanCode[];
  quotes?: Partial<Record<PlanCode, PlanQuote>>;
  actionFor?: (plan: PlanCode) => React.ReactNode;
}) {
  const q = (c: PlanCode) => quotes?.[c] ?? quotePlan(c);
  const top = recommended[0];
  const fonasaBlock = (
    <section aria-labelledby="camino-fonasa" className={cn("rounded-[var(--radius-card)] p-4", highlighted === "fonasa" ? "bg-koinonos-tint-secondary" : "bg-white/60")}>
      <h3 id="camino-fonasa" className="font-display text-lg font-bold">Camino 1 · Plan Comunidad Fonasa</h3>
      {fonasa.length === 0 ? (
        <p className="mt-2 text-sm">Este camino incluye sesiones grupales y, por tus respuestas, te conviene atención 100 % individual.</p>
      ) : (
        <div className="mt-3 grid gap-4">{fonasa.map((c) => <PlanCard key={c} quote={q(c)} recommended={c === top} action={actionFor?.(c)} />)}</div>
      )}
    </section>
  );
  const isapreBlock = (
    <section aria-labelledby="camino-isapre" className={cn("rounded-[var(--radius-card)] p-4", highlighted === "isapre" ? "bg-koinonos-tint-secondary" : "bg-white/60")}>
      <h3 id="camino-isapre" className="font-display text-lg font-bold">Camino 2 · Planes Isapre (Doble Ahorro)</h3>
      <p className="mt-1 text-sm">Descuento sobre el valor lista y boletas exentas para pedir reembolso.</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">{isapre.map((c) => <PlanCard key={c} quote={q(c)} recommended={c === top} action={actionFor?.(c)} />)}</div>
    </section>
  );
  return (
    <div className="space-y-6">
      {d0 && (
        <section aria-labelledby="puerta-d0" className="rounded-[var(--radius-card)] bg-koinonos-tint-accent p-4">
          <h3 id="puerta-d0" className="font-display text-lg font-bold">Puerta D0 · Empieza sin compromiso</h3>
          <div className="mt-3"><PlanCard quote={q(d0)} action={actionFor?.(d0)} /></div>
        </section>
      )}
      {highlighted === "isapre" ? <>{isapreBlock}{fonasaBlock}</> : <>{fonasaBlock}{isapreBlock}</>}
    </div>
  );
}
