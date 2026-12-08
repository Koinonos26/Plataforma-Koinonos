import type { Metadata } from "next";
import Link from "next/link";
import { BrandHeader } from "@/shared/ui/brand-header";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";

export const metadata: Metadata = { title: "Necesito ayuda" };
export const dynamic = "force-dynamic";

/**
 * Ayuda humana visible. Los canales vienen de variables de entorno para no
 * publicar datos de contacto por error:
 *   SUPPORT_WHATSAPP_E164 (+569...), SUPPORT_EMAIL, SUPPORT_HOURS, SUPPORT_RESPONSE_TIME.
 */
function support() {
  const wa = process.env.SUPPORT_WHATSAPP_E164?.replace(/[^\d]/g, "");
  return {
    whatsapp: wa && wa.length >= 10 ? `https://wa.me/${wa}` : null,
    email: process.env.SUPPORT_EMAIL && /^\S+@\S+\.\S+$/.test(process.env.SUPPORT_EMAIL) ? process.env.SUPPORT_EMAIL : null,
    hours: process.env.SUPPORT_HOURS ?? "lunes a jueves, de 8:00 a 21:00, y viernes, de 8:00 a 16:00 (días hábiles)",
    response: process.env.SUPPORT_RESPONSE_TIME ?? "dentro de 1 día hábil",
  };
}

const faqs: { q: string; a: React.ReactNode }[] = [
  { q: "¿Cómo reservo una hora?", a: <>Entra a <Link className="underline" href="/portal/agenda">Mi agenda</Link>, elige el tipo de atención, el profesional y la hora, y confirma. Necesitas un plan activo.</> },
  { q: "¿Puedo cancelar o cambiar mi hora?", a: <>Sí, desde Mi agenda. Si faltan más de 24 horas, la sesión vuelve a tu plan y puedes reservar otra. Con menos de 24 horas se descuenta como inasistencia.</> },
  { q: "¿Cómo entro a la sesión en línea?", a: <>En Mi agenda aparece el botón &quot;Entrar a la sala&quot; 10 minutos antes. Antes de entrar probamos tu cámara, micrófono y conexión.</> },
  { q: "No me llegó el código para firmar", a: <>Revisa que tu celular esté bien escrito en Mis datos y pide un código nuevo. Si sigue sin llegar, escríbenos.</> },
  { q: "¿Quién ve mi información?", a: <>Solo tu equipo de cuidado. Cada apertura de tu ficha queda registrada. Puedes revisar, corregir o pedir tus datos en <Link className="underline" href="/portal/arcop">Mis datos</Link>.</> },
];

export default function AyudaPage() {
  const s = support();
  return (
    <>
      <BrandHeader />
      <main id="contenido" className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <h1 className="font-display text-3xl font-bold">¿En qué te podemos ayudar?</h1>

        <Alert tone="danger" title="Si estás en peligro o piensas en hacerte daño">
          <p>
            Llama ahora a <a className="font-semibold underline" href="tel:*4141">*4141</a> (línea de prevención del suicidio, gratuita, 24 horas),
            a <a className="font-semibold underline" href="tel:6003607777">Salud Responde 600 360 7777</a> o a urgencias <a className="font-semibold underline" href="tel:131">131</a>.
            Este canal de ayuda no atiende emergencias.
          </p>
        </Alert>

        <Card>
          <CardTitle>Habla con una persona del equipo</CardTitle>
          <CardDescription>Atendemos {s.hours}. Respondemos {s.response}.</CardDescription>
          <div className="mt-4 flex flex-wrap gap-3">
            {s.whatsapp && <a className="k-btn k-btn-cta" href={s.whatsapp} target="_blank" rel="noopener noreferrer">Escribir por WhatsApp</a>}
            {s.email && <a className="k-btn k-btn-ghost" href={`mailto:${s.email}`}>Escribir un correo</a>}
            {!s.whatsapp && !s.email && <p>El canal de contacto se publicará pronto.</p>}
          </div>
        </Card>

        <Card>
          <CardTitle>Preguntas frecuentes</CardTitle>
          <div className="mt-3 space-y-2">
            {faqs.map((f) => (
              <details key={f.q} className="rounded-[0.625rem] border border-koinonos-border p-3">
                <summary className="cursor-pointer font-semibold">{f.q}</summary>
                <p className="mt-2">{f.a}</p>
              </details>
            ))}
          </div>
        </Card>
      </main>
    </>
  );
}
