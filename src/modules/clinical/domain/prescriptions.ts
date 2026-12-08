/**
 * Receta simple, retenida y cheque.
 *
 * La base de datos exige que el emisor tenga RNPI validado y facultad de
 * prescribir (trigger prescriber_check) y fija la vigencia (trigger
 * set_prescription_validity, CHECK prescription_validity). Aquí se valida el
 * contenido, se resuelve la vigencia según la regla aprobada y se genera el
 * código de verificación que va impreso con QR en el documento.
 *
 * Vigencia (regla aprobada 07-12-2026):
 *  - Retenida y cheque: 30 días fijos, aviso al paciente el día 25 y firma
 *    electrónica avanzada (FEA) obligatoria; sin FEA la receta queda PENDIENTE_FEA.
 *  - Simple: 30 días por defecto; 60, 90 o 180 a elección del médico, o
 *    tratamiento permanente (sin fecha de término).
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { clinicalRecord } from "@/config/koinonos.config";

export const PrescriptionItem = z.object({
  drug: z.string().trim().min(2).max(120),
  presentation: z.string().trim().min(2).max(120),
  dose: z.string().trim().min(1).max(80),
  frequency: z.string().trim().min(2).max(80),
  durationDays: z.number().int().min(1).max(180),
  quantity: z.string().trim().min(1).max(60),
  instructions: z.string().trim().max(300).optional(),
});

export const prescriptionKinds = ["SIMPLE", "RETAINED", "CHEQUE"] as const;
export type PrescriptionKind = (typeof prescriptionKinds)[number];
export const prescriptionKindLabel: Record<PrescriptionKind, string> = { SIMPLE: "Simple", RETAINED: "Retenida", CHEQUE: "Cheque" };

const rv = clinicalRecord.prescriptionValidity;

export const PrescriptionInput = z
  .object({
    kind: z.enum(prescriptionKinds),
    /** Solo receta simple: 30 (por defecto), 60, 90 o 180 días. */
    validDays: z
      .number()
      .int()
      .refine((d) => (rv.simpleOptionsDays as readonly number[]).includes(d), { message: `Vigencia permitida: ${rv.simpleOptionsDays.join(", ")} días.` })
      .optional(),
    /** Solo receta simple: tratamiento permanente, sin fecha de término. */
    permanent: z.boolean().optional(),
    items: z.array(PrescriptionItem).min(1).max(clinicalRecord.prescriptionMaxItems),
  })
  .superRefine((v, ctx) => {
    if (v.kind !== "SIMPLE" && (v.permanent || (v.validDays !== undefined && v.validDays !== rv.fixedDays[v.kind]))) {
      ctx.addIssue({ code: "custom", path: ["validDays"], message: `La receta ${prescriptionKindLabel[v.kind].toLowerCase()} tiene vigencia fija de ${rv.fixedDays[v.kind]} días.` });
    }
    if (v.kind === "SIMPLE" && v.permanent && v.validDays !== undefined) {
      ctx.addIssue({ code: "custom", path: ["validDays"], message: "Un tratamiento permanente no lleva días de vigencia." });
    }
  });
export type PrescriptionInput = z.infer<typeof PrescriptionInput>;

export interface PrescriptionValidity {
  validDays: number;
  isPermanent: boolean;
}

/** Vigencia que corresponde a la receta según su tipo (misma regla que la base). */
export function resolvePrescriptionValidity(input: Pick<PrescriptionInput, "kind" | "validDays" | "permanent">): PrescriptionValidity {
  if (input.kind !== "SIMPLE") return { validDays: rv.fixedDays[input.kind], isPermanent: false };
  if (input.permanent) return { validDays: rv.simpleDefaultDays, isPermanent: true };
  return { validDays: input.validDays ?? rv.simpleDefaultDays, isPermanent: false };
}

export const prescriptionRequiresFea = (kind: PrescriptionKind): boolean => (rv.feaRequiredFor as readonly string[]).includes(kind);

export type PrescriptionState = "PENDIENTE_FEA" | "VIGENTE" | "VENCIDA";
export const prescriptionStateLabel: Record<PrescriptionState, string> = {
  PENDIENTE_FEA: "Pendiente de firma electrónica avanzada",
  VIGENTE: "Vigente",
  VENCIDA: "Vencida",
};

/** Mismo criterio que clinical_core.prescription_state. `today` es la fecha de Chile (AAAA-MM-DD). */
export function prescriptionState(p: { kind: PrescriptionKind; signed: boolean; validUntil: string | null }, today: string): PrescriptionState {
  if (prescriptionRequiresFea(p.kind) && !p.signed) return "PENDIENTE_FEA";
  if (p.validUntil !== null && p.validUntil < today) return "VENCIDA";
  return "VIGENTE";
}

/** Fecha de hoy en Chile (AAAA-MM-DD). */
export function chileToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Documento canónico de la receta que se envía a firmar con FEA: JSON con
 * claves ordenadas, sin espacios. Su SHA-256 identifica lo que el médico firma.
 */
export function prescriptionDocument(p: {
  id: string; patientId: string; practitionerId: string; kind: PrescriptionKind; issuedAt: Date;
  validUntil: string | null; verificationCode: string; items: PrescriptionInput["items"];
}): { json: string; sha256: string } {
  const json = JSON.stringify({
    id: p.id, issuedAt: p.issuedAt.toISOString(), items: p.items, kind: p.kind, patientId: p.patientId,
    practitionerId: p.practitionerId, validUntil: p.validUntil, verificationCode: p.verificationCode,
  });
  return { json, sha256: createHash("sha256").update(json).digest("hex") };
}

export const prescriptionAad = (patientId: string) => `prescriptions.items_enc:${patientId}`;

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O, 1/I para dictarlo por teléfono

/** Código de verificación de 12 caracteres en grupos de 4 (≈ 60 bits). */
export function verificationCode(bytes = randomBytes(12)): string {
  let out = "";
  for (let i = 0; i < 12; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

/**
 * Fecha de término (AAAA-MM-DD) contada desde la fecha de emisión en Chile, o
 * null si es tratamiento permanente. La base calcula lo mismo en el trigger.
 */
export function prescriptionValidUntil(v: PrescriptionValidity, issuedAt: Date): string | null {
  if (v.isPermanent) return null;
  const d = new Date(`${chileToday(issuedAt)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + v.validDays);
  return d.toISOString().slice(0, 10);
}

export const CertificateInput = z.object({
  kind: z.enum(clinicalRecord.certificateKinds),
  body: z.string().trim().min(10).max(4000),
});
export type CertificateInput = z.infer<typeof CertificateInput>;
export const certificateAad = (patientId: string) => `certificates.body_enc:${patientId}`;

export const PsychometricInput = z.object({
  instrument: z.enum(clinicalRecord.psychometricInstruments),
  instrumentOther: z.string().trim().max(80).optional(),
  administeredAt: z.iso.date(),
  scores: z.array(z.object({ scale: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(40) })).min(1).max(40),
  interpretation: z.string().trim().max(4000),
});
export type PsychometricInput = z.infer<typeof PsychometricInput>;
export const psychometricAad = (patientId: string) => `psychometric_tests.scores_enc:${patientId}`;
