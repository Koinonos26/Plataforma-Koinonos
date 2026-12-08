/**
 * Bolsas anónimas de atención.
 *
 *  PAE_PASTORAL   bolsa del Campo para pastores y esposas de pastores; cada
 *                 persona recibe su propio código (independientes entre sí).
 *  INSTITUTIONAL  bolsa de una institución (p. ej., UnACh/CALA) para
 *                 colaboradores y jefaturas.
 *
 * La composición es el número de créditos por prestación; la base calcula el
 * total. Se factura como "Bolsa Institucional Anónima N° X — N créditos
 * ejecutados", sin nombres, RUT ni profesional.
 */
import { z } from "zod";

export const bagKinds = ["PAE_PASTORAL", "INSTITUTIONAL"] as const;
export type BagKind = (typeof bagKinds)[number];
export const bagKindLabel: Record<BagKind, string> = { PAE_PASTORAL: "PAE pastoral", INSTITUTIONAL: "Institucional" };

export const bagServiceKinds = ["PSYCHOTHERAPY", "PSYCHIATRY", "PSYCHIATRY_IJ", "MEV_INDIVIDUAL", "PSYCHOMETRY", "COUPLE_THERAPY", "EXPLORATORY"] as const;
export type BagServiceKind = (typeof bagServiceKinds)[number];
export const bagServiceLabel: Record<BagServiceKind, string> = {
  PSYCHOTHERAPY: "Psicoterapia",
  PSYCHIATRY: "Psiquiatría adultos",
  PSYCHIATRY_IJ: "Psiquiatría infanto-juvenil",
  MEV_INDIVIDUAL: "Medicina del estilo de vida",
  PSYCHOMETRY: "Psicometría",
  COUPLE_THERAPY: "Terapia de pareja",
  EXPLORATORY: "Sesión exploratoria",
};

export const audiencesByKind: Record<BagKind, readonly ("PASTOR" | "PASTOR_SPOUSE" | "COLLABORATOR" | "LEADER")[]> = {
  PAE_PASTORAL: ["PASTOR", "PASTOR_SPOUSE"],
  INSTITUTIONAL: ["COLLABORATOR", "LEADER"],
};

export const Composition = z.partialRecord(z.enum(bagServiceKinds), z.number().int().min(0).max(10_000))
  .refine((c) => Object.values(c).reduce((a, b) => a + (b ?? 0), 0) > 0, { message: "La bolsa debe tener al menos un crédito." });
export type Composition = z.infer<typeof Composition>;

export const CreateBagInput = z.object({
  clientId: z.uuid(),
  kind: z.enum(bagKinds),
  composition: Composition,
  validFrom: z.iso.date(),
  validUntil: z.iso.date(),
}).refine((v) => v.validUntil > v.validFrom, { message: "La vigencia debe terminar después de comenzar.", path: ["validUntil"] });
export type CreateBagInput = z.infer<typeof CreateBagInput>;

export const IssueCodesInput = z.object({
  audience: z.enum(["PASTOR", "PASTOR_SPOUSE", "COLLABORATOR", "LEADER"]),
  n: z.number().int().min(1).max(500),
});

export const bagCodePattern = /^(PA|IN)(-[A-HJ-NP-Z2-9]{4}){3}$/;
export const RedeemInput = z.object({
  patientId: z.uuid(),
  code: z.string().trim().toUpperCase().regex(bagCodePattern, "El código tiene el formato PA-XXXX-XXXX-XXXX o IN-XXXX-XXXX-XXXX."),
});

export const totalCredits = (c: Composition): number => Object.values(c).reduce((a, b) => a + (b ?? 0), 0);

/** Glosa de factura ciega (la misma que arma la base). */
export const blindInvoiceText = (publicNumber: number, credits: number): string =>
  `Bolsa Institucional Anónima N° ${publicNumber} — ${credits} créditos ejecutados`;

/**
 * Composición de la bolsa institucional UnACh/CALA (Ola 1, #3):
 * 120 psicología + 12 psiquiatría + 10 MEV, con 15 % de descuento sobre lista.
 */
export const unachCalaComposition: Composition = { PSYCHOTHERAPY: 120, PSYCHIATRY: 12, MEV_INDIVIDUAL: 10 };
