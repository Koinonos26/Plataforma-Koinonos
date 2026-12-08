import { NextResponse } from "next/server";
import { z } from "zod";
import { withRlsContext } from "@/lib/db/rls";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { kindLabel, modalityLabel } from "@/modules/scheduling/domain/agenda";
import { buildIcs } from "@/modules/scheduling/domain/ics";

/** "Agregar a mi calendario": descarga un .ics de una hora propia (la base filtra por RLS). */
export const GET = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "patient.agenda" });
  const id = z.uuid().parse((await params).id);
  const a = await withRlsContext({ userId: claims.sub, role: claims.role }, (tx) =>
    tx.appointment.findUnique({ where: { id }, select: { id: true, startsAt: true, endsAt: true, serviceKind: true, modality: true } }));
  if (!a) throw new HttpError(404, "NOT_FOUND");
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const online = a.modality === "ONLINE" || a.modality === "SMA_GROUP";
  const ics = buildIcs({
    uid: a.id,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    title: `KOINONOS · ${kindLabel[a.serviceKind] ?? "Sesión"}`,
    location: online ? "En línea (sala KOINONOS)" : (modalityLabel[a.modality] ?? "Presencial"),
    description: online
      ? `La sala abre 10 minutos antes. Entra desde Mi agenda: ${base}/portal/agenda`
      : `Revisa los detalles en Mi agenda: ${base}/portal/agenda`,
    url: `${base}/portal/agenda`,
  });
  return new NextResponse(ics, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="koinonos-${a.startsAt.toISOString().slice(0, 10)}.ics"`,
      "cache-control": "no-store",
    },
  });
});
