import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { brand } from "@/config/koinonos.config";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { DEMO_ACCOUNTS, ViewAsToken, findDemoUser, presentationEnabled } from "@/modules/identity/application/presentation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { ViewAsButton } from "@/modules/identity/ui/view-as-button";
import { DemoVideoCard } from "@/modules/identity/ui/demo-video-card";
import { videoProvider } from "@/modules/telemedicine/infrastructure/livekit";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";

export const metadata: Metadata = { title: "Modo presentación" };
export const dynamic = "force-dynamic";

export default async function PresentacionPage() {
  if (!presentationEnabled()) redirect("/");
  const s = await getSession();
  if (!s) redirect("/ingresar?perfil=equipo&next=/presentacion");
  const owner = await verifyChallengeToken("view_as", (await cookies()).get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner && s.role !== "ADMIN" && s.role !== "SUPER_ADMIN") redirect("/");
  const available = await Promise.all(DEMO_ACCOUNTS.map(async (a) => ({ ...a, ok: (await findDemoUser(a.local)) !== null })));

  return (
    <main id="contenido" className="mx-auto max-w-4xl px-4 py-8">
      <div className="flex items-center gap-3">
        <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
        <h1 className="font-display text-3xl font-bold">Modo presentación</h1>
      </div>
      <p className="mt-2">
        Recorre la plataforma como cada perfil, con datos de demostración. Al entrar a un perfil verás una barra arriba para volver aquí.
        {owner ? <> Estás viendo como <strong>{s.name}</strong>.</> : null}
      </p>
      {available.every((a) => !a.ok) && (
        <Alert tone="warning">No hay cuentas de demostración en esta base. Se crean en la próxima publicación si la base está vacía.</Alert>
      )}
      <ol className="mt-6 grid gap-4 sm:grid-cols-2">
        {available.map((a, i) => (
          <li key={a.local}>
            <Card className="h-full">
              <CardTitle>{i + 1}. {a.label}</CardTitle>
              <CardDescription>{a.area}</CardDescription>
              <p className="mt-2 text-sm">{a.shows}</p>
              <div className="mt-4">
                {a.ok ? <ViewAsButton cuenta={a.local}>Entrar como {a.label.toLowerCase()}</ViewAsButton> : <span className="text-sm opacity-80">No disponible en esta base.</span>}
              </div>
            </Card>
          </li>
        ))}
        <li className="sm:col-span-2">
          <Card>
            <CardTitle>Videollamada de prueba</CardTitle>
            <CardDescription>Sala de videoconsulta cifrada</CardDescription>
            <p className="mt-2 text-sm">Crea una cita en línea que empieza ahora entre Ignacio Herrera y la psicóloga demo, para probar cámara, micrófono, chat y calidad de conexión.</p>
            <DemoVideoCard videoReady={videoProvider().isConfigured()} />
          </Card>
        </li>
        <li>
          <Card className="h-full">
            <CardTitle>Público, sin cuenta</CardTitle>
            <CardDescription>Sitio y tamizaje</CardDescription>
            <p className="mt-2 text-sm">Página de inicio, tamizaje de 19 preguntas y propuesta de planes.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link className="k-btn k-btn-ghost" href="/" target="_blank">Abrir inicio</Link>
              <Link className="k-btn k-btn-ghost" href="/triaje" target="_blank">Abrir tamizaje</Link>
            </div>
          </Card>
        </li>
      </ol>
      {owner && (
        <div className="mt-8"><ViewAsButton cuenta="propia" variant="ghost">Volver a mi cuenta ({owner.name})</ViewAsButton></div>
      )}
    </main>
  );
}
