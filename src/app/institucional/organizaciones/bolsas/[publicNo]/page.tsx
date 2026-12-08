import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { bagDetail, BagError } from "@/modules/pastoral-pae/application/bag-service";
import { bagKindLabel, bagServiceLabel, type BagServiceKind } from "@/modules/pastoral-pae/domain/bags";
import { BlindInvoiceForm, IssueCodesForm } from "@/modules/pastoral-pae/ui/bag-forms";

export const metadata: Metadata = { title: "Bolsa de atención" };
const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "long", year: "numeric" });

/** Detalle de bolsa para administración y Finanzas (el cliente ve solo totales). */
export default async function BolsaPage({ params }: { params: Promise<{ publicNo: string }> }) {
  const s = await getSession();
  const { publicNo } = await params;
  if (!s) redirect(`/ingresar?next=/institucional/organizaciones/bolsas/${publicNo}`);
  const n = Number(publicNo);
  if (!Number.isInteger(n) || n <= 0) notFound();
  const ctx = { userId: s.sub, role: s.role };
  const b = await bagDetail(ctx, n).catch((e) => { if (e instanceof BagError) notFound(); throw e; });
  const staff = s.role === "ADMIN" || s.role === "SUPER_ADMIN";
  const used = Object.values(b.usedByKind).reduce((a, x) => a + x, 0);

  return (
    <div className="space-y-6">
      <p><Link className="underline" href="/institucional/organizaciones">← Organizaciones</Link></p>
      <header>
        <h1 className="font-display text-3xl font-bold">Bolsa Institucional Anónima N° {b.publicNumber}</h1>
        <p>{bagKindLabel[b.kind]} · {b.clientName} · vigente del {fmt(b.validFrom)} al {fmt(b.validUntil)}</p>
      </header>
      <Card>
        <CardTitle>Créditos</CardTitle>
        <table className="mt-4 w-full text-left text-sm">
          <thead><tr className="border-b border-koinonos-border"><th className="py-2 pr-3">Prestación</th><th className="py-2 pr-3">Créditos</th><th className="py-2 pr-3">Ejecutados</th><th className="py-2">Disponibles</th></tr></thead>
          <tbody>
            {Object.entries(b.composition).map(([k, v]) => (
              <tr key={k} className="border-b border-koinonos-border">
                <td className="py-2 pr-3">{bagServiceLabel[k as BagServiceKind] ?? k}</td>
                <td className="py-2 pr-3">{v}</td>
                <td className="py-2 pr-3">{b.usedByKind[k] ?? 0}</td>
                <td className="py-2">{v - (b.usedByKind[k] ?? 0)}</td>
              </tr>
            ))}
            <tr><th scope="row" className="py-2 pr-3">Total</th><td className="py-2 pr-3">{b.creditsTotal}</td><td className="py-2 pr-3">{used}</td><td className="py-2">{b.creditsTotal - used}</td></tr>
          </tbody>
        </table>
      </Card>
      {staff && (
        <Card>
          <CardTitle>Códigos de acceso</CardTitle>
          <CardDescription>Cada persona recibe su propio código; los de pastores y de esposas de pastores son independientes. Ninguno se puede volver a mostrar.</CardDescription>
          <div className="mt-4"><IssueCodesForm publicNumber={b.publicNumber} kind={b.kind} /></div>
        </Card>
      )}
      <Card>
        <CardTitle>Factura ciega</CardTitle>
        <CardDescription>Glosa del período para el documento tributario, sin nombres, RUT ni profesional.</CardDescription>
        <div className="mt-4"><BlindInvoiceForm publicNumber={b.publicNumber} /></div>
      </Card>
    </div>
  );
}
