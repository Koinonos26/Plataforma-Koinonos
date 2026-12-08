/**
 * Control de acceso por rol (RBAC) en la capa de aplicación.
 *
 * Es la primera barrera: decide qué rutas y acciones ofrece la app a cada rol.
 * La barrera definitiva es RLS en PostgreSQL, que aplica aunque este archivo
 * tuviera un error. Los permisos clínicos además exigen relación de cuidado
 * (care_team_members), cosa que solo la base puede verificar.
 */
import type { UserRole } from "@/generated/prisma/enums";

export const permissions = [
  // Portal Paciente
  "patient.portal",
  "patient.triage.claim",
  "patient.consent.sign",
  "patient.habits.write",
  "patient.rom.answer",
  "patient.arcop.request",
  "patient.plans.quote",
  "patient.payments",
  "patient.agenda",
  // Videoconsulta (paciente, representante y profesionales)
  "video.join",
  // Portal Clínico
  "clinical.record.read",
  "clinical.record.write",
  "clinical.prescribe",
  "clinical.alerts.manage",
  "clinical.agenda",
  "clinical.sma",
  "clinical.wallet",
  "clinical.arcop.manage",
  // Institucional
  "school.dashboard",
  "org.idok.dashboard",
  "org.pae.manage",
  // Administración
  "admin.users",
  "admin.flags",
  "finance.billing",
  "executive.panel",
  "audit.read",
] as const;
export type Permission = (typeof permissions)[number];

const clinician: Permission[] = [
  "clinical.record.read",
  "clinical.record.write",
  "clinical.alerts.manage",
  "clinical.agenda",
  "clinical.wallet",
  "video.join",
];

export const rolePermissions: Record<UserRole, readonly Permission[]> = {
  PATIENT: [
    "patient.portal",
    "patient.triage.claim",
    "patient.consent.sign",
    "patient.habits.write",
    "patient.rom.answer",
    "patient.arcop.request",
    "patient.plans.quote",
    "patient.payments",
    "patient.agenda",
    "video.join",
  ],
  GUARDIAN: ["patient.portal", "patient.triage.claim", "patient.consent.sign", "patient.arcop.request", "patient.plans.quote", "patient.payments", "patient.agenda", "video.join"],
  PSYCHOLOGIST: clinician,
  PSYCHIATRIST: [...clinician, "clinical.prescribe"],
  PSYCHIATRIST_IJ: [...clinician, "clinical.prescribe"],
  MEV_PHYSICIAN: [...clinician, "clinical.prescribe", "clinical.sma"],
  MEDICAL_DIRECTOR: [...clinician, "clinical.prescribe", "clinical.sma", "clinical.arcop.manage"],
  SCHOOL_COORD: ["school.dashboard"],
  ORG_CLIENT_ADMIN: ["org.idok.dashboard", "org.pae.manage"],
  FINANCE: ["finance.billing", "executive.panel"],
  // La administración de Koinonos opera los colegios (registra el tamizaje) y ve los reportes institucionales.
  ADMIN: ["admin.users", "school.dashboard", "org.idok.dashboard", "org.pae.manage", "executive.panel"],
  SUPER_ADMIN: ["admin.users", "admin.flags", "school.dashboard", "org.idok.dashboard", "org.pae.manage", "finance.billing", "executive.panel", "audit.read"],
  AUDITOR: ["audit.read"],
};

export function can(role: UserRole, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}

/** Roles que pueden ingresar solo con contraseña (el resto exige segundo factor). */
export const rolesWithoutMandatoryMfa: readonly UserRole[] = ["PATIENT", "GUARDIAN"];

/**
 * Segundo factor obligatorio para todo rol que no sea paciente o apoderado.
 * Excepción decidida por Rodrigo (08-12): en el entorno de pruebas
 * (APP_ENV=staging) nadie usa segundo factor. Producción no cambia.
 */
export function requiresMfa(roles: readonly UserRole[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.APP_ENV === "staging") return false;
  return roles.some((r) => !rolesWithoutMandatoryMfa.includes(r));
}

/** Página de inicio de cada rol tras ingresar. */
export const homeByRole: Record<UserRole, string> = {
  PATIENT: "/portal",
  GUARDIAN: "/portal",
  PSYCHOLOGIST: "/clinico",
  PSYCHIATRIST: "/clinico",
  PSYCHIATRIST_IJ: "/clinico",
  MEV_PHYSICIAN: "/clinico",
  MEDICAL_DIRECTOR: "/clinico",
  SCHOOL_COORD: "/institucional",
  ORG_CLIENT_ADMIN: "/institucional",
  FINANCE: "/admin",
  ADMIN: "/admin",
  SUPER_ADMIN: "/admin",
  AUDITOR: "/admin",
};

/**
 * Rol activo por defecto cuando el usuario tiene varios. Se elige el portal
 * de trabajo habitual: clínico, luego institucional, administración y
 * finalmente paciente. El usuario puede cambiar de rol después.
 */
const priority: UserRole[] = [
  "MEDICAL_DIRECTOR",
  "PSYCHIATRIST",
  "PSYCHIATRIST_IJ",
  "PSYCHOLOGIST",
  "MEV_PHYSICIAN",
  "SCHOOL_COORD",
  "ORG_CLIENT_ADMIN",
  "FINANCE",
  "ADMIN",
  "SUPER_ADMIN",
  "AUDITOR",
  "GUARDIAN",
  "PATIENT",
];

export function defaultRole(roles: readonly UserRole[]): UserRole | undefined {
  return priority.find((r) => roles.includes(r));
}
