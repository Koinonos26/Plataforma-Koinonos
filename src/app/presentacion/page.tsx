import type { Metadata, Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { brand } from "@/config/koinonos.config";
import { Alert } from "@/shared/ui/alert";
import { DEMO_ACCOUNTS, ViewAsToken, findDemoUser, presentationEnabled } from "@/modules/identity/application/presentation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { ViewAsButton } from "@/modules/identity/ui/view-as-button";
import { DemoVideoCard } from "@/modules/identity/ui/demo-video-card";
import { catalogEntry } from "@/modules/identity/ui/presentation-catalog";
import { PresentationCatalogView } from "@/modules/identity/ui/presentation-catalog-view";
import { ResetDemoButton } from "@/modules/identity/ui/reset-demo-button";
import { videoProvider } from "@/modules/telemedicine/infrastructure/livekit";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";
import { homeByRole } from "@/lib/security/rbac";

export const metadata: Metadata = { title: "Centro de Demostración" };
export const dynamic = "force-dynamic";

export default async function PresentacionPage() {
  if (!presentationEnabled()) redirect("/");
  const s = await getSession();
  if (!s) redirect("/ingresar?perfil=equipo&next=/presentacion");
  const owner = await verifyChallengeToken("view_as", (await cookies()).get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner && s.role !== "ADMIN" && s.role !== "SUPER_ADMIN") redirect("/");
  const items = await Promise.all(
    DEMO_ACCOUNTS.map(async (a) => ({ local: a.local, ok: (await findDemoUser(a.local)) !== null, entry: catalogEntry(a.local, a.label, a.area, a.shows) })),
  );
  const presenter = owner?.name ?? s.name;

  return (
    <div className="min-h-dvh">
      <header className="border-b border-koinonos-border bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Image src={brand.symbolPath} alt="" width={40} height={40} priority />
            <div className="leading-tight">
              <p className="font-display text-sm font-extrabold tracking-[0.14em]">KOINONOS</p>
              <p className="text-xs text-koinonos-ink-soft">Propósito Compartido</p>
            </div>
          </div>
          <div className="hidden h-8 w-px bg-koinonos-border sm:block" aria-hidden />
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-xl font-bold sm:text-2xl">Centro de Demostración</h1>
            <span className="rounded-full border border-[#F3D3B0] bg-koinonos-tint-accent px-2.5 py-0.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-[#8A4B12]">
              Entorno demo · Datos ficticios
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
            <span className="inline-flex items-center gap-2 rounded-full border border-koinonos-border bg-koinonos-bg py-1 pl-1 pr-3 text-sm">
              <span aria-hidden className="grid size-7 place-items-center rounded-full bg-koinonos-primary text-xs font-bold text-white">
                {initials(presenter)}
              </span>
              <span><span className="sr-only">Presentador: </span><strong className="font-semibold">{presenter}</strong></span>
            </span>
            <ResetDemoButton viewingAs={owner !== null} />
            {owner ? (
              <ViewAsButton cuenta="propia">Ir a mi panel</ViewAsButton>
            ) : (
              <Link href={homeByRole[s.role] as Route} className="inline-flex min-h-9 items-center justify-center rounded-[0.625rem] bg-koinonos-secondary px-3 text-sm font-semibold text-white hover:bg-[#156A70]">
                Ir a mi panel
              </Link>
            )}
          </div>
        </div>
      </header>

      <main id="contenido" className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
        <p className="mt-6 max-w-3xl text-koinonos-ink-soft">
          Recorre la plataforma con cada perfil. Al entrar a uno verás una barra superior para cambiar de perfil o volver a este catálogo.
        </p>
        {items.every((a) => !a.ok) && (
          <div className="mt-4">
            <Alert tone="warning">No hay cuentas de demostración en esta base. Se crean en la próxima publicación si la base está vacía.</Alert>
          </div>
        )}
        <div className="mt-4">
          <PresentationCatalogView
            items={items}
            extras={
              <section aria-labelledby="herramientas-titulo">
                <header className="mb-5 border-b border-koinonos-border pb-3">
                  <h2 id="herramientas-titulo" className="font-display text-xl font-bold">Herramientas de demostración</h2>
                  <p className="mt-1 text-sm text-koinonos-ink-soft">Videoconsulta de prueba y vistas públicas, sin cuenta.</p>
                </header>
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
                  <article className="k-card flex h-full flex-col overflow-hidden md:col-span-2">
                    <div className="h-[3px] bg-koinonos-secondary" aria-hidden />
                    <div className="p-5">
                      <h3 className="font-display text-lg font-bold">Videollamada de prueba</h3>
                      <p className="mt-1 text-sm text-koinonos-ink-soft">
                        Crea una cita en línea que empieza ahora entre Ignacio Herrera y la psicóloga demo, para probar cámara, micrófono, chat y calidad de conexión.
                      </p>
                      <DemoVideoCard videoReady={videoProvider().isConfigured()} />
                    </div>
                  </article>
                  <article className="k-card flex h-full flex-col justify-between overflow-hidden">
                    <div className="h-[3px] bg-koinonos-primary" aria-hidden />
                    <div className="flex-1 p-5">
                      <h3 className="font-display text-lg font-bold">Sitio público</h3>
                      <p className="mt-1 text-sm text-koinonos-ink-soft">Página de inicio, tamizaje de 19 preguntas y propuesta de planes.</p>
                    </div>
                    <div className="flex flex-wrap gap-2 border-t border-koinonos-line px-5 py-4">
                      <Link className="k-btn k-btn-ghost min-h-9 text-sm" href="/" target="_blank">Abrir inicio</Link>
                      <Link className="k-btn k-btn-ghost min-h-9 text-sm" href="/triaje" target="_blank">Abrir tamizaje</Link>
                    </div>
                  </article>
                </div>
              </section>
            }
          />
        </div>
      </main>
    </div>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}
