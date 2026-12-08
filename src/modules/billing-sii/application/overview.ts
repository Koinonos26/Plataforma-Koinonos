/** Lecturas de la pantalla Tributario (Finanzas). */
import { withRlsContext } from "@/lib/db/rls";
import type { FinanceCtx } from "./dte-service";

const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

export async function taxOverview(ctx: FinanceCtx) {
  return withRlsContext(ctx, async (tx) => {
    const stock = await tx.$queryRaw<{ issuer: string; dte_type: number; remaining: bigint; authorized: bigint; remaining_pct: number }[]>`
      SELECT t.issuer, t.dte_type, coalesce(s.remaining, 0) AS remaining, coalesce(s.authorized, 0) AS authorized, coalesce(s.remaining_pct, 0)::float AS remaining_pct
        FROM (VALUES ('SPA', 33), ('SPA', 41), ('SPA', 61), ('FOUNDATION', 34), ('FOUNDATION', 61)) t(issuer, dte_type)
        LEFT JOIN billing.caf_stock s ON s.issuer::text = t.issuer AND s.dte_type = t.dte_type
       ORDER BY t.issuer DESC, t.dte_type`;
    const queue = await tx.$queryRaw<{ issuer: string; status: string; n: bigint }[]>`
      SELECT issuer::text, status::text, count(*) AS n FROM billing.dte_documents GROUP BY 1, 2 ORDER BY 1, 2`;
    const recent = await tx.dteDocument.findMany({
      orderBy: { createdAt: "desc" },
      take: 25,
      select: { id: true, issuer: true, dteType: true, folio: true, status: true, totalClp: true, description: true, isBlind: true, attempts: true, lastError: true, createdAt: true, issuedAt: true },
    });
    const f29 = await tx.f29Draft.findMany({ orderBy: [{ period: "desc" }, { issuer: "asc" }], take: 8 });
    const payments = await tx.$queryRaw<{ id: string; plan_code: string | null; installment_no: number | null; amount_clp: number; refunded_clp: number; gateway: string; paid_at: Date | null; status: string }[]>`
      SELECT p.id, c.plan_code, p.installment_no::int, p.amount_clp, p.refunded_clp, p.gateway::text, p.paid_at, p.status::text
        FROM billing.payments p LEFT JOIN clinical_core.care_plans c ON c.id = p.care_plan_id
       WHERE p.status IN ('PAID','REFUNDED') ORDER BY p.paid_at DESC NULLS LAST LIMIT 20`;
    return {
      stock: stock.map((s) => ({ issuer: s.issuer, dteType: s.dte_type, remaining: n(s.remaining), authorized: n(s.authorized), remainingPct: Number(s.remaining_pct) })),
      queue: queue.map((q) => ({ issuer: q.issuer, status: q.status, n: n(q.n) })),
      recent,
      f29: f29.map((d) => ({
        issuer: d.issuer, period: d.period.toISOString().slice(0, 10), debit: n(d.debitIvaClp), creditUsable: n(d.creditIvaUsableClp), factor: Number(d.proportionalFactor),
        ivaToPay: n(d.ivaToPayClp), remanente: n(d.remanenteClp), retentions: n(d.retentionsClp), ppm: n(d.ppmClp), total: n(d.totalToPayClp),
        salesAffect: n(d.salesAffectClp), salesExempt: n(d.salesExemptClp),
      })),
      payments,
    };
  });
}
