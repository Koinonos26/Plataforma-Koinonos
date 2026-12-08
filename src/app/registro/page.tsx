import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Card } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { RegisterForm } from "@/modules/identity/ui/register-form";
import { GoogleSignup, googleConfig } from "@/modules/identity/infrastructure/google";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";

export const metadata: Metadata = { title: "Crear cuenta" };
export const dynamic = "force-dynamic";

/**
 * Registro del público. Con Google configurado, la cuenta se crea con Google
 * (sin contraseña): primero se verifica el correo en Google y luego se piden
 * solo los datos que faltan. Sin Google, queda el registro con contraseña.
 */
export default async function RegistroPage({ searchParams }: { searchParams: Promise<{ plan?: string; google?: string }> }) {
  const sp = await searchParams;
  const plan = sp.plan && /^[A-Za-z0-9_-]{1,40}$/.test(sp.plan) ? sp.plan : undefined;
  const googleOn = googleConfig() !== null;
  const signup = sp.google === "1"
    ? await verifyChallengeToken("google_signup", (await cookies()).get(COOKIE.googleSignup)?.value, GoogleSignup)
    : null;
  const startHref = `/api/auth/google/start${plan ? `?plan=${encodeURIComponent(plan)}` : ""}`;

  return (
    <>
      <BrandHeader />
      <main id="contenido" className="px-4 py-8">
        <Card className="mx-auto max-w-lg">
          <h1 className="font-display text-2xl font-bold">Crea tu cuenta</h1>
          {signup ? (
            <>
              <p className="mt-1">Ya verificamos tu cuenta de Google. Completa estos datos y listo: no necesitas crear una contraseña.</p>
              <div className="mt-6"><RegisterForm plan={plan ?? signup.plan} google={{ email: signup.email, name: signup.name }} /></div>
            </>
          ) : googleOn ? (
            <div className="mt-4 space-y-4">
              {sp.google === "1" && <Alert tone="warning">Pasó demasiado tiempo. Vuelve a hacer clic en &quot;Crear mi cuenta con Google&quot;.</Alert>}
              <p>Usa tu cuenta de Google: no tendrás que recordar otra contraseña. Después completarás la ficha y firmarás el consentimiento.</p>
              <a href={startHref} className="k-btn k-btn-cta w-full">Crear mi cuenta con Google</a>
              <p className="text-sm opacity-80">¿No tienes cuenta de Google? Puedes crear una gratis con tu correo actual en accounts.google.com.</p>
            </div>
          ) : (
            <>
              <p className="mt-1">Toma un par de minutos. Después completarás la ficha y firmarás el consentimiento.</p>
              <div className="mt-6"><RegisterForm plan={plan} /></div>
            </>
          )}
          <p className="mt-6 text-center">¿Ya tienes cuenta? <Link className="font-semibold underline" href="/ingresar">Ingresa</Link></p>
        </Card>
      </main>
    </>
  );
}
