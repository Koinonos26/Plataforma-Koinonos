import type { Metadata } from "next";
import { Card, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { SimpleMarkdown } from "@/shared/ui/markdown";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { ConsentSigner } from "@/modules/patient-portal/ui/consent-signer";
import { consentStatus, currentTemplate } from "@/modules/patient-portal/application/consent-service";

export const metadata: Metadata = { title: "Consentimiento informado" };

const roleTitle = {
  PATIENT: "Tu consentimiento",
  LEGAL_REPRESENTATIVE: "Paso 1 · Firma del representante legal",
  MINOR_ASSENT: "Paso 2 · Asentimiento del niño, niña o adolescente",
} as const;

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const { ctx, patient } = await portalContext((await searchParams).p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  const status = await consentStatus(ctx, patient.id);

  if (status.complete) {
    return <Alert tone="success" title="Consentimiento firmado">Todo listo para tu primera sesión. Puedes revocarlo desde «Mis datos».</Alert>;
  }
  // Se firma en orden: primero el representante, luego el asentimiento.
  const role = status.pending[0]!;
  const tpl = await currentTemplate(ctx, role);
  if (!tpl) return <Alert tone="danger">No hay un texto de consentimiento publicado. Avísanos para resolverlo.</Alert>;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="font-display text-3xl font-bold">{roleTitle[role]}</h1>
      <Card>
        <article aria-label="Texto del consentimiento" className="max-h-[60vh] overflow-y-auto pr-2" tabIndex={0}>
          <SimpleMarkdown source={tpl.bodyMarkdown} />
        </article>
        <p className="mt-4 text-xs text-koinonos-primary/60">Versión {tpl.version} · huella SHA-256 {tpl.bodySha256.slice(0, 16)}…</p>
      </Card>
      <Card>
        <CardTitle className="text-lg">Firma electrónica</CardTitle>
        <div className="mt-4"><ConsentSigner patientId={patient.id} signerRole={role} version={tpl.version} /></div>
      </Card>
    </div>
  );
}
