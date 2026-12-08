"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/form";

/**
 * Acciones del profesional sobre una cita: entrar a la sala (en línea),
 * iniciar (presencial o Flex-Box), cerrar, registrar inasistencia (desde el
 * minuto 15) o cancelar con motivo. El reloj se actualiza cada 30 s para que
 * el botón de inasistencia aparezca sin recargar.
 */
export function AppointmentActions({
  id, status, modality, startsAt, endsAt, noShowFrom, now: serverNow,
}: {
  id: string;
  status: string;
  modality: string;
  startsAt: string;
  endsAt: string;
  noShowFrom: string;
  now: string;
}) {
  const [now, setNow] = useState(() => new Date(serverNow).getTime());
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const open = status === "SCHEDULED" || status === "CONFIRMED";
  const startWindow = now >= Date.parse(startsAt) - 15 * 60_000 && now <= Date.parse(endsAt);
  const noShowReady = now >= Date.parse(noShowFrom);
  const minutesToNoShow = Math.ceil((Date.parse(noShowFrom) - now) / 60_000);

  if (!open && status !== "IN_PROGRESS") return null;

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <div className="flex flex-wrap gap-2">
        {modality === "ONLINE" && (open || status === "IN_PROGRESS") && startWindow && (
          <Link className="k-btn k-btn-primary" href={`/sala/${id}` as "/clinico"}>Entrar a la sala</Link>
        )}
        {modality !== "ONLINE" && open && startWindow && (
          <ActionButton path={`/api/clinico/citas/${id}`} body={{ action: "start" }} label="Iniciar atención" />
        )}
        {status === "IN_PROGRESS" && (
          <ActionButton path={`/api/clinico/citas/${id}`} body={{ action: "complete" }} label="Cerrar atención"
            confirm="¿Cerrar y descontar la sesión del plan?" />
        )}
        {open && noShowReady && (
          <ActionButton path={`/api/clinico/citas/${id}`} body={{ action: "no-show" }} label="Paciente no se presentó" variant="ghost"
            confirm="¿Registrar inasistencia? Se descuenta la sesión y se liquida el honorario." />
        )}
        {open && !cancelling && <Button size="sm" variant="ghost" onClick={() => setCancelling(true)}>Cancelar</Button>}
      </div>
      {open && !noShowReady && now >= Date.parse(startsAt) && (
        <p className="text-sm">Inasistencia disponible en {minutesToNoShow} min.</p>
      )}
      {cancelling && (
        <div className="flex w-full max-w-sm flex-col gap-2">
          <label htmlFor={`reason-${id}`} className="text-sm font-semibold">Motivo de la cancelación (lo verá el paciente)</label>
          <Input id={`reason-${id}`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          <div className="flex gap-2">
            <ActionButton path={`/api/clinico/citas/${id}`} body={{ action: "cancel", reason }} label="Confirmar cancelación" variant="danger"
              disabled={reason.trim().length < 3} onDone={() => setCancelling(false)} />
            <Button size="sm" variant="ghost" onClick={() => setCancelling(false)}>Volver</Button>
          </div>
        </div>
      )}
    </div>
  );
}
