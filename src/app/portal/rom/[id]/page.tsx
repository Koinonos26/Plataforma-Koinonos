import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Card } from "@/shared/ui/card";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { RomForm } from "@/modules/patient-portal/ui/rom-form";
import { romItems } from "@/modules/patient-portal/domain/rom-items";
import { withRlsContext } from "@/lib/db/rls";

export const metadata: Metadata = { title: "Cuestionario" };

export default async function RomPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ p?: string }> }) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const { ctx, patient } = await portalContext((await searchParams).p);
  const a = await withRlsContext(ctx, (tx) =>
    tx.romAssessment.findFirst({ where: { id: id.data, status: "SENT" }, select: { instrument: true, sessionNumber: true, patientId: true } }),
  );
  if (!a || a.instrument === "PHQ4") notFound();
  const spec = romItems[a.instrument];
  return (
    <Card className="mx-auto max-w-2xl">
      <h1 className="font-display text-2xl font-bold">{spec.title}</h1>
      <p className="mt-2">{spec.stem}</p>
      <div className="mt-6">
        <RomForm id={id.data} items={spec.items} options={spec.options} backHref={patient ? `/portal?p=${a.patientId}` : "/portal"} />
      </div>
    </Card>
  );
}
