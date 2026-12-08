import type { Metadata } from "next";
import { cookies } from "next/headers";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Alert } from "@/shared/ui/alert";
import { COOKIE } from "@/lib/security/cookies";
import { flag } from "@/lib/flags";
import { publicForm } from "@/modules/org-idok/application/idok-service";
import { tokenMark } from "@/modules/org-idok/domain/idok";
import { IdokSurvey } from "@/modules/org-idok/ui/idok-survey";

export const metadata: Metadata = { title: "Encuesta de bienestar organizacional", robots: { index: false, follow: false } };

/** Encuesta IDOK-42 "Right On Site": se abre desde el QR, sin cuenta. */
export default async function EncuestaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const enabled = await flag("b2b.org_idok42");
  const form = enabled ? await publicForm(token) : null;
  const marks = ((await cookies()).get(COOKIE.idok)?.value ?? "").split(".");

  return (
    <>
      <BrandHeader />
      <main id="contenido" className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        {!form ? (
          <Alert tone="info" title="Encuesta no disponible">El código QR no es válido o fue reemplazado. Pide el afiche vigente a quien organiza la encuesta.</Alert>
        ) : (
          <>
            <header className="space-y-2">
              <h1 className="font-display text-3xl font-bold">{form.title}</h1>
              <p>Te tomará entre 8 y 12 minutos. Responde pensando en tu experiencia real, no en lo que se espera.</p>
            </header>
            <Alert tone="info" title="Tu respuesta es anónima">
              No pedimos tu nombre, RUT, correo ni cuenta, y no guardamos tu dirección IP ni la hora. Solo registramos el área, tu rol y la fecha.
              Nadie de tu organización ve respuestas individuales: los resultados se informan en grupos de 5 o más personas.
            </Alert>
            <IdokSurvey token={token.toUpperCase()} form={form} alreadyAnswered={marks.includes(tokenMark(token))} />
          </>
        )}
        <aside className="text-sm" aria-label="Ayuda inmediata">
          ¿Necesitas ayuda ahora? Llama al <a className="font-semibold underline" href="tel:*4141">*4141</a> (Prevención del Suicidio, gratuito, 24 horas) o a{" "}
          <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a>.
        </aside>
      </main>
    </>
  );
}
