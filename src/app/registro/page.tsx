import type { Metadata } from "next";
import Link from "next/link";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Card } from "@/shared/ui/card";
import { RegisterForm } from "@/modules/identity/ui/register-form";

export const metadata: Metadata = { title: "Crear cuenta" };

export default async function RegistroPage({ searchParams }: { searchParams: Promise<{ plan?: string }> }) {
  const { plan } = await searchParams;
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="px-4 py-8">
        <Card className="mx-auto max-w-lg">
          <h1 className="font-display text-2xl font-bold">Crea tu cuenta</h1>
          <p className="mt-1">Toma un par de minutos. Después completarás la ficha y firmarás el consentimiento.</p>
          <div className="mt-6"><RegisterForm plan={plan} /></div>
          <p className="mt-6 text-center">¿Ya tienes cuenta? <Link className="font-semibold underline" href="/ingresar">Ingresa</Link></p>
        </Card>
      </main>
    </>
  );
}
