/**
 * Equipo: roles que la administración puede dar de alta, etiquetas y
 * validación del formulario. Sin acceso a la base (lo usa también la vista).
 */
import { z } from "zod";

export const CLINICAL_ROLES = ["PSYCHOLOGIST", "PSYCHIATRIST", "PSYCHIATRIST_IJ", "MEV_PHYSICIAN"] as const;
export const STAFF_ROLES = [...CLINICAL_ROLES, "MEDICAL_DIRECTOR", "FINANCE", "ADMIN", "AUDITOR", "SUPER_ADMIN"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
/** Roles que solo SUPER_ADMIN puede otorgar (separación de funciones). */
export const SUPER_ONLY_ROLES: readonly StaffRole[] = ["ADMIN", "AUDITOR", "SUPER_ADMIN"];

export const staffRoleLabel: Record<StaffRole, string> = {
  PSYCHOLOGIST: "Psicólogo/a",
  PSYCHIATRIST: "Psiquiatra adultos",
  PSYCHIATRIST_IJ: "Psiquiatra infantojuvenil",
  MEV_PHYSICIAN: "Médico/a de estilo de vida",
  MEDICAL_DIRECTOR: "Dirección médica",
  FINANCE: "Finanzas",
  ADMIN: "Administración",
  AUDITOR: "Auditoría",
  SUPER_ADMIN: "Administración general",
};

/** Profesión que se guarda en la ficha profesional según el rol clínico. */
export const professionByRole: Record<(typeof CLINICAL_ROLES)[number], string> = {
  PSYCHOLOGIST: "PSICOLOGIA",
  PSYCHIATRIST: "PSIQUIATRIA",
  PSYCHIATRIST_IJ: "PSIQUIATRIA_IJ",
  MEV_PHYSICIAN: "MEDICINA_ESTILO_VIDA",
};

export const isClinicalRole = (r: string): r is (typeof CLINICAL_ROLES)[number] => (CLINICAL_ROLES as readonly string[]).includes(r);

const bool = z.union([z.boolean(), z.literal("on"), z.literal("true"), z.literal("false"), z.literal("")]).optional()
  .transform((v) => v === true || v === "on" || v === "true");

export const StaffInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(3).max(120),
  role: z.enum(STAFF_ROLES),
  rnpi: z.string().trim().max(20).regex(/^[0-9A-Za-z-]*$/).optional().default(""),
  rnpiVerified: bool,
  specialties: z.string().trim().max(300).optional().default("")
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 10)),
  acceptsMinors: bool,
  canPrescribe: bool,
}).superRefine((v, ctx) => {
  if (v.rnpiVerified && !v.rnpi) ctx.addIssue({ code: "custom", path: ["rnpi"], message: "RNPI_REQUIRED" });
});
export type StaffInput = z.input<typeof StaffInput>;

/** Para la vista: roles que esta sesión puede otorgar. */
export function grantableRoles(role: string): StaffRole[] {
  if (role === "SUPER_ADMIN") return [...STAFF_ROLES];
  if (role === "ADMIN") return STAFF_ROLES.filter((r) => !SUPER_ONLY_ROLES.includes(r));
  return [];
}

export const isStaffRole = (r: string): r is StaffRole => (STAFF_ROLES as readonly string[]).includes(r);
