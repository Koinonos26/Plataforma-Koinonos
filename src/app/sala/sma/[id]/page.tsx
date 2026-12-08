import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { VideoRoom } from "@/modules/telemedicine/ui/video-room";

export const metadata: Metadata = { title: "Consulta grupal" };

/** Sala grupal para pacientes inscritos. El médico entra desde /clinico/sma/[id] (con panel lateral). */
export default async function SalaSmaPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getSession();
  if (!s) redirect("/ingresar");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  if (s.role !== "PATIENT" && s.role !== "GUARDIAN") redirect(`/clinico/sma/${id}` as "/clinico");
  return (
    <div className="space-y-3">
      <p className="text-sm">
        Consulta médica grupal de estilo de vida. Cada persona tiene un turno individual de 4 minutos. Lo que se comparte en el grupo es confidencial:
        no grabes ni compartas la pantalla. Para temas privados usa el chat con el médico.
      </p>
      <VideoRoom joinPath={`/api/video/sma/${id}/ingresar`} exitHref="/portal/agenda" title="Consulta grupal de estilo de vida" />
    </div>
  );
}
