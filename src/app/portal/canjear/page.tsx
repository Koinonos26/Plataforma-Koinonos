import type { Metadata } from "next";
import { Alert } from "@/shared/ui/alert";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { RedeemCodeForm } from "@/modules/pastoral-pae/ui/bag-forms";

export const metadata: Metadata = { title: "Canjear código" };

/** Canje de un código de bolsa PAE pastoral o institucional. */
export default async function CanjearPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const sp = await searchParams;
  const { patients, patient } = await portalContext(sp.p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/canjear" />
      <h1 className="font-display text-3xl font-bold">Canjear un código</h1>
      <Card>
        <CardTitle>¿Tu Campo o institución te dio un código?</CardTitle>
        <CardDescription>
          Al canjearlo se activa un plan sin costo para ti. Tu Campo o institución no sabe quién usó el código ni ve tu información clínica:
          solo recibe el número de créditos utilizados.
        </CardDescription>
        <div className="mt-4"><RedeemCodeForm patientId={patient.id} /></div>
      </Card>
    </div>
  );
}
