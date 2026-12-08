import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { VideoRoom } from "@/modules/telemedicine/ui/video-room";

export const metadata: Metadata = { title: "Videoconsulta" };

export default async function SalaPage({ params }: { params: Promise<{ appointmentId: string }> }) {
  const s = await getSession();
  if (!s) redirect("/ingresar");
  const { appointmentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(appointmentId)) notFound();
  const patientSide = s.role === "PATIENT" || s.role === "GUARDIAN";
  return (
    <VideoRoom
      joinPath={`/api/video/citas/${appointmentId}/ingresar`}
      exitHref={patientSide ? "/portal/agenda" : "/clinico"}
      title="Tu videoconsulta"
    />
  );
}
