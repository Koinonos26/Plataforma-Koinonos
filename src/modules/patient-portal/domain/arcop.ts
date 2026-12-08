/**
 * Derechos ARCOP (Ley N° 21.719 de protección de datos personales).
 *
 * Plazo de respuesta: parametrizable. Se usan 30 días corridos como valor
 * inicial [VERIFICAR plazo exacto y su cómputo con asesoría legal antes de producción].
 *
 * La ficha clínica se conserva 15 años (custodia legal); la cancelación de
 * datos clínicos no procede en ese período y se responde como
 * REJECTED_LEGAL_RETENTION. Sí procede la rectificación de datos administrativos.
 */
import { z } from "zod";

export const arcopResponseDays = Number(process.env.ARCOP_RESPONSE_DAYS ?? 30);

export const ArcopKind = z.enum(["ACCESS", "RECTIFICATION", "CANCELLATION", "OPPOSITION", "PORTABILITY"]);
export type ArcopKind = z.infer<typeof ArcopKind>;

export const ArcopRequestInput = z
  .object({
    kind: ArcopKind,
    detail: z.string().trim().max(2000).optional(),
    /** Solo cancelación: si abarca datos clínicos o solo administrativos/comunicaciones. */
    scope: z.enum(["ADMINISTRATIVE", "CLINICAL", "COMMUNICATIONS"]).default("ADMINISTRATIVE"),
  })
  .refine((v) => v.kind !== "RECTIFICATION" || (v.detail && v.detail.length >= 5), {
    message: "Indique qué dato desea corregir",
    path: ["detail"],
  });
export type ArcopRequestInput = z.infer<typeof ArcopRequestInput>;

export const arcopCopy: Record<ArcopKind, { title: string; text: string }> = {
  ACCESS: { title: "Acceso", text: "Recibir una copia de su ficha (PDF y archivo HL7 FHIR)." },
  RECTIFICATION: { title: "Rectificación", text: "Corregir datos administrativos: nombre, teléfono, dirección, previsión." },
  CANCELLATION: { title: "Supresión", text: "Eliminar datos que ya no sean necesarios. La ficha clínica no puede eliminarse durante 15 años." },
  OPPOSITION: { title: "Oposición", text: "Oponerse a un tratamiento específico, por ejemplo, mensajes de seguimiento." },
  PORTABILITY: { title: "Portabilidad", text: "Recibir sus datos en formato estructurado (HL7 FHIR) para llevarlos a otro prestador." },
};

export function arcopDueDate(createdAt: Date, days = arcopResponseDays): Date {
  return new Date(createdAt.getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * Decisión inicial automática. La supresión de datos clínicos durante la
 * custodia queda rechazada con fundamento legal; el resto pasa a revisión.
 */
export function initialArcopStatus(
  input: ArcopRequestInput,
  retentionUntil: Date | null,
  now = new Date(),
): { status: "RECEIVED" | "REJECTED_LEGAL_RETENTION"; responseNote: string | null } {
  if (input.kind === "CANCELLATION" && input.scope === "CLINICAL" && retentionUntil && retentionUntil > now) {
    return {
      status: "REJECTED_LEGAL_RETENTION",
      responseNote: `La ficha clínica debe conservarse hasta ${retentionUntil.toISOString().slice(0, 10)} (custodia legal de 15 años). Puede solicitar acceso o portabilidad en cualquier momento.`,
    };
  }
  return { status: "RECEIVED", responseNote: null };
}
