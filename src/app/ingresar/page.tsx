import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { brand } from "@/config/koinonos.config";
import { Card } from "@/shared/ui/card";
import { LoginForm, type Audience } from "@/modules/identity/ui/login-form";
import { flag } from "@/lib/flags";
import { googleConfig } from "@/modules/identity/infrastructure/google";

export const metadata: Metadata = { title: "Ingresar" };

const notices: Record<string, string> = {
  "sesion-revocada": "Cerramos tu sesión por seguridad porque detectamos un uso inusual. Vuelve a ingresar.",
  "claveunica-no-disponible": "El ingreso con ClaveÚnica aún no está disponible.",
  "claveunica-sin-cuenta": "No encontramos una cuenta asociada a tu RUN. Crea tu cuenta primero.",
  "claveunica-error": "No pudimos completar el ingreso con ClaveÚnica. Inténtalo de nuevo.",
  "google-no-disponible": "El ingreso con Google aún no está configurado.",
  "google-sin-cuenta": "Tu correo de Google no está asociado a una cuenta de KOINONOS. Crea tu cuenta primero con ese mismo correo.",
  "google-sin-cuenta-equipo": "Ese correo de Google no está habilitado para el equipo. Pide a administración que te dé acceso, o ingresa por \"Pacientes y familias\".",
  "google-cancelado": "Cancelaste el ingreso con Google.",
  "google-error": "No pudimos completar el ingreso con Google. Inténtalo de nuevo.",
  "cuenta-inactiva": "Tu cuenta está inactiva. Escríbenos para revisarla.",
};

export const dynamic = "force-dynamic";

export default async function IngresarPage({ searchParams }: { searchParams: Promise<{ next?: string; motivo?: string; paso?: string; perfil?: string }> }) {
  const sp = await searchParams;
  const claveUnica = await flag("integrations.claveunica").catch(() => false);
  const initialStep = sp.paso === "mfa" ? "mfa" : sp.paso === "mfa-enrolar" ? "mfa_enroll" : undefined;
  const audience: Audience = sp.perfil === "equipo" || initialStep ? "equipo" : "publico";
  const tab = (a: Audience, label: string) => (
    <Link
      href={a === "equipo" ? "/ingresar?perfil=equipo" : "/ingresar"}
      aria-current={audience === a ? "page" : undefined}
      className={`flex-1 rounded-md px-3 py-2 text-center text-sm font-semibold ${audience === a ? "bg-koinonos-primary text-white" : "text-koinonos-primary hover:bg-koinonos-bg"}`}
    >
      {label}
    </Link>
  );
  return (
    <main id="contenido" className="flex min-h-dvh items-center justify-center px-4 py-10">
      <Card className="w-full max-w-md">
        <Image src={brand.logoPath} alt={`${brand.name}, ${brand.tagline}`} width={220} height={88} className="mx-auto h-auto w-52" priority />
        <h1 className="mt-6 text-center font-display text-2xl font-bold">Ingresa a tu cuenta</h1>
        {!initialStep && (
          <nav aria-label="Tipo de ingreso" className="mt-6 flex gap-1 rounded-lg border border-koinonos-border p-1">
            {tab("publico", "Pacientes y familias")}
            {tab("equipo", "Profesionales y directivos")}
          </nav>
        )}
        <div className="mt-6">
          <LoginForm audience={audience} next={sp.next} initialStep={initialStep} notice={sp.motivo ? notices[sp.motivo] : undefined} claveUnica={claveUnica} google={googleConfig() !== null} />
        </div>
        {audience === "publico" && <p className="mt-6 text-center">¿Primera vez? <Link className="font-semibold underline" href="/triaje">Haz el triaje</Link> o entra con Google y crearemos tu cuenta.</p>}
      </Card>
    </main>
  );
}
