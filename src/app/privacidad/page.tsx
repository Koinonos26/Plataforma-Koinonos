import type { Metadata } from "next";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Card } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";

export const metadata: Metadata = { title: "Política de privacidad" };

/** Resumen de la política. [REVISIÓN LEGAL PENDIENTE antes de producción.] */
export default function PrivacidadPage() {
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="px-4 py-8">
        <Card className="mx-auto max-w-3xl space-y-4">
          <h1 className="font-display text-3xl font-bold">Política de privacidad</h1>
          <Alert tone="warning">Versión preliminar en revisión legal.</Alert>
          <p>KOINONOS trata tus datos personales conforme a la Ley N° 21.719 y tus datos de salud conforme a la Ley N° 20.584. Los datos de salud son datos sensibles: se guardan cifrados y solo los ve el equipo que te atiende.</p>
          <h2 className="font-display text-xl font-bold">Para qué usamos tus datos</h2>
          <p>Para darte atención de salud, coordinar tus sesiones, emitir boletas y medir tu evolución. No vendemos ni cedemos tus datos. Los colegios, iglesias y empresas en convenio solo reciben estadísticas agregadas que no permiten identificarte (grupos de al menos 5 personas).</p>
          <h2 className="font-display text-xl font-bold">Cuánto tiempo los guardamos</h2>
          <p>La ficha clínica se conserva 15 años desde la última atención, como exige la normativa de salud. Los demás datos se eliminan cuando dejan de ser necesarios o cuando lo pidas, si la ley lo permite.</p>
          <h2 className="font-display text-xl font-bold">Tus derechos</h2>
          <p>Puedes pedir acceso, rectificación, supresión, oposición y portabilidad desde «Mis datos» en tu cuenta.</p>
        </Card>
      </main>
    </>
  );
}
