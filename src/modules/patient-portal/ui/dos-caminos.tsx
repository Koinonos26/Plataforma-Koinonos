import { plans, type PlanCode } from "@/config/koinonos.config";
import { formatClp, pricePerSessionClp, quotePlan, totalSavingsClp, type PlanQuote } from "../domain/quote";
import { Badge } from "@/shared/ui/badge";
import { cn } from "@/shared/lib/cn";

/*
 * Diseño de decisión aplicado (neuromarketing ético, ver docs/PROPUESTA-PAGO.md):
 * - Opción sugerida por el triaje primero y explicada (efecto por defecto, sin preselección oculta).
 * - Precio por sesión y cuota mensual junto al total (encuadre que reduce el "dolor de pagar"
 *   sin esconder el precio total, que exige la Ley 19.496).
 * - Ahorro expresado en pesos frente al valor lista real (anclaje verificable).
 * - Menos opciones a la vista: los planes no sugeridos quedan a un clic (sobrecarga de elección).
 * - Sin urgencia falsa, contadores, escasez inventada ni mensajes de culpa.
 */

/** Tarjeta de un plan con precio, cuotas y abono D0 (si corresponde). */
export function PlanCard({ quote, recommended, action }: { quote: PlanQuote; recommended?: boolean; action?: React.ReactNode }) {
  const p = plans[quote.plan];
  const cuotas = quote.installments;
  const enCuotas = cuotas.length > 1;
  const ahorro = totalSavingsClp(quote);
  const porSesion = pricePerSessionClp(quote);
  return (
    <article
      className={cn("k-card flex flex-col p-5", recommended && "border-2 border-koinonos-secondary")}
      aria-labelledby={`plan-${quote.plan}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-koinonos-secondary">{quote.plan === "FONASA" ? "Plan Fonasa" : `Plan ${quote.plan}`}</span>
        {recommended && <Badge>Sugerido por tu triaje</Badge>}
      </div>
      <h3 id={`plan-${quote.plan}`} className="mt-1 font-display text-lg font-bold">{p.name}</h3>
      <p className="mt-1 text-sm text-koinonos-primary/80">{p.description}</p>

      <div className="mt-4">
        {enCuotas ? (
          <>
            <p>
              <span className="font-display text-2xl font-bold">{cuotas.length} cuotas de {formatClp(cuotas[0]!)}</span>
              <span className="ml-1 text-sm">sin interés</span>
            </p>
            {cuotas[cuotas.length - 1] !== cuotas[0] && (
              <p className="text-xs">La última cuota es de {formatClp(cuotas[cuotas.length - 1]!)} por redondeo.</p>
            )}
            <p className="mt-1 text-sm font-semibold">Total del plan: {formatClp(quote.netPriceClp)}</p>
          </>
        ) : (
          <p><span className="font-display text-2xl font-bold">{formatClp(quote.netPriceClp)}</span> <span className="text-sm">pago único</span></p>
        )}
        {quote.sessions > 1 && (
          <p className="mt-1 text-sm">Equivale a {formatClp(porSesion)} por sesión ({quote.sessions} sesiones).</p>
        )}
      </div>

      {ahorro > 0 && (
        <dl className="mt-3 space-y-1 rounded-[var(--radius-card)] bg-koinonos-tint-secondary/60 p-3 text-sm">
          {quote.discountClp > 0 && (
            <div className="flex justify-between gap-2">
              <dt>Si pagaras cada sesión por separado</dt>
              <dd><s aria-label={`Valor lista ${formatClp(quote.listPriceClp)}`}>{formatClp(quote.listPriceClp)}</s></dd>
            </div>
          )}
          {quote.d0CreditClp > 0 && (
            <div className="flex justify-between gap-2 text-light-green">
              <dt>Abono de tu sesión D0</dt><dd className="font-semibold">−{formatClp(quote.d0CreditClp)}</dd>
            </div>
          )}
          <div className="flex justify-between gap-2 font-semibold">
            <dt>Ahorras</dt>
            <dd>{formatClp(ahorro)}{quote.discountClp > 0 && ` (${quote.discountPct.toLocaleString("es-CL")} % de descuento)`}</dd>
          </div>
        </dl>
      )}

      <ul className="mt-3 space-y-1 text-xs text-koinonos-primary/75">
        <li>Tienes {quote.validityDays} días para usar tus sesiones.</li>
        {quote.plan !== "FONASA" && quote.plan !== "D0" && (
          <li>Recibes boletas exentas por {formatClp(quote.reimbursableBoletasClp)} para pedir reembolso a tu Isapre. Cuánto te devuelven depende de tu plan de salud.</li>
        )}
      </ul>
      {action && <div className="mt-auto pt-4">{action}</div>}
    </article>
  );
}

/**
 * "Dos Caminos de Acceso": Puerta D0 + Camino 1 (Fonasa) + Camino 2 (Isapre).
 * Siempre se muestran ambos caminos; se destaca el que calza con la previsión.
 * Si el triaje sugiere un plan, va primero y los demás planes Isapre no
 * sugeridos quedan plegados (un clic para verlos).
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
  const available = new Set<PlanCode>([...(d0 ? [d0] : []), ...fonasa, ...isapre]);
  const top = recommended.find((c) => available.has(c) && c !== "D0");
  const rec = new Set(recommended);
  const card = (c: PlanCode) => <PlanCard key={c} quote={q(c)} recommended={rec.has(c)} action={actionFor?.(c)} />;

  const isapreRest = isapre.filter((c) => c !== top);
  const isapreShown = top ? isapreRest.filter((c) => rec.has(c)) : isapreRest;
  const isapreFolded = top ? isapreRest.filter((c) => !rec.has(c)) : [];

  const fonasaBlock = (
    <section aria-labelledby="camino-fonasa" className={cn("rounded-[var(--radius-card)] p-4", highlighted === "fonasa" ? "bg-koinonos-tint-secondary" : "bg-white/60")}>
      <h3 id="camino-fonasa" className="font-display text-lg font-bold">Camino 1 · Plan Comunidad Fonasa</h3>
      {fonasa.length === 0 ? (
        <p className="mt-2 text-sm">Este camino incluye sesiones grupales y, por tus respuestas, te conviene atención 100 % individual.</p>
      ) : fonasa.every((c) => c === top) ? (
        <p className="mt-2 text-sm">Es el plan que te sugerimos arriba.</p>
      ) : (
        <div className="mt-3 grid gap-4">{fonasa.filter((c) => c !== top).map(card)}</div>
      )}
    </section>
  );
  const isapreBlock = (
    <section aria-labelledby="camino-isapre" className={cn("rounded-[var(--radius-card)] p-4", highlighted === "isapre" ? "bg-koinonos-tint-secondary" : "bg-white/60")}>
      <h3 id="camino-isapre" className="font-display text-lg font-bold">Camino 2 · Planes Isapre (Doble Ahorro)</h3>
      <p className="mt-1 text-sm">Pagas menos que sesión a sesión y recibes boletas exentas para pedir reembolso.</p>
      {isapreShown.length > 0 && <div className="mt-3 grid gap-4 sm:grid-cols-2">{isapreShown.map(card)}</div>}
      {isapreFolded.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold underline">Ver los otros {isapreFolded.length} planes Isapre</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">{isapreFolded.map(card)}</div>
        </details>
      )}
    </section>
  );
  return (
    <div className="space-y-6">
      {top && (
        <section aria-labelledby="punto-de-partida" className="rounded-[var(--radius-card)] bg-koinonos-tint-secondary p-4">
          <h3 id="punto-de-partida" className="font-display text-lg font-bold">Tu punto de partida sugerido</h3>
          <p className="mt-1 text-sm">Lo sugerimos según tus respuestas. Puedes elegir cualquier otro camino de esta página.</p>
          <div className="mt-3">{card(top)}</div>
        </section>
      )}
      {d0 && (
        <section aria-labelledby="puerta-d0" className="rounded-[var(--radius-card)] bg-koinonos-tint-accent p-4">
          <h3 id="puerta-d0" className="font-display text-lg font-bold">¿Prefieres conocernos primero? Puerta D0</h3>
          <p className="mt-1 text-sm">Una sola sesión, sin amarre. Si después contratas un plan dentro de 14 días, su valor completo se descuenta.</p>
          <div className="mt-3">{card(d0)}</div>
        </section>
      )}
      {highlighted === "isapre" ? <>{isapreBlock}{fonasaBlock}</> : <>{fonasaBlock}{isapreBlock}</>}
    </div>
  );
}
