"use client";
import Link from "next/link";
import { useState } from "react";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";

/** Entrar a la sala y cancelar, con advertencia clara cuando faltan menos de 24 horas. */
export function PatientAppointmentActions({
  id, canJoin, smaSessionId, cancelOutcome,
}: {
  id: string;
  canJoin: boolean;
  smaSessionId: string | null;
  cancelOutcome: "CANCELLED_BY_PATIENT" | "CANCELLED_LATE" | null;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        {canJoin && <Link className="k-btn k-btn-cta" href={(smaSessionId ? `/sala/sma/${smaSessionId}` : `/sala/${id}`) as "/portal"}>Entrar a la sala</Link>}
        {cancelOutcome && <a className="k-btn k-btn-ghost" href={`/api/agenda/citas/${id}/calendario`} download>Agregar a mi calendario</a>}
        {cancelOutcome && !open && <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Cancelar hora</Button>}
      </div>
      {open && cancelOutcome && (
        <div className="w-full max-w-md space-y-2 rounded-[0.625rem] border border-koinonos-border bg-white p-3">
          {cancelOutcome === "CANCELLED_LATE" ? (
            <p role="alert" className="font-semibold text-light-red">
              Faltan menos de 24 horas: si cancelas ahora, la sesión se descuenta de tu plan igual que una inasistencia.
            </p>
          ) : (
            <p>Faltan más de 24 horas: la sesión vuelve a tu plan y puedes reservar otra.</p>
          )}
          <Field id={`cr-${id}`} label="Motivo (opcional, ayuda a tu profesional)">
            <Input id={`cr-${id}`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <ActionButton path={`/api/agenda/citas/${id}/cancelar`} body={{ reason: reason.trim() || "Cancelada por el paciente" }} label="Confirmar cancelación" variant="danger" />
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Mantener mi hora</Button>
          </div>
        </div>
      )}
    </div>
  );
}
