import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { clinicianContext } from "@/modules/clinical/ui/clinician-context";
import { smaRoom } from "@/modules/scheduling/application/sma-service";
import { AgendaError } from "@/modules/scheduling/application/db-errors";
import { SmaPanel } from "@/modules/scheduling/ui/sma-panel";
import { VideoRoom } from "@/modules/telemedicine/ui/video-room";

export const metadata: Metadata = { title: "Sala SMA" };

export default async function SmaRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await clinicianContext("clinical.sma");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  let room;
  try {
    room = await smaRoom(ctx, id);
  } catch (e) {
    if (e instanceof AgendaError) notFound();
    throw e;
  }
  const initial = JSON.parse(JSON.stringify(room)) as Parameters<typeof SmaPanel>[0]["initial"];
  const panel = <SmaPanel smaId={id} initial={initial} />;
  if (room.closedAt) return <div className="mx-auto max-w-xl">{panel}</div>;
  return (
    <VideoRoom
      joinPath={`/api/video/sma/${id}/ingresar`}
      exitHref="/clinico/sma"
      title={`SMA: ${room.topic ?? "Consulta grupal MEV"}`}
      aside={panel}
    />
  );
}
