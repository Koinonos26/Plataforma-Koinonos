/**
 * Alta y estado del equipo (Administración → Equipo).
 *
 * Todo pasa por funciones de la base (migración 2100): platform.register_staff,
 * platform.set_staff_active y platform.staff_directory. La base decide quién
 * puede otorgar qué rol; esta capa valida el formulario, traduce los errores
 * y deja constancia en la bitácora.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { appendAudit } from "@/modules/audit/application/append";
import { SUPER_ONLY_ROLES, StaffInput, isClinicalRole, professionByRole } from "../domain/team";

export { grantableRoles, staffRoleLabel, STAFF_ROLES, type StaffRole } from "../domain/team";

export type TeamCtx = RlsContext & { userId: string };

export class TeamError extends Error {
  constructor(readonly code: "FORBIDDEN" | "SUPER_ADMIN_REQUIRED" | "INVALID" | "SELF_CHANGE" | "NOT_FOUND" | "RNPI_REQUIRED") {
    super(code);
  }
}

export const teamMessages: Record<TeamError["code"], [number, string]> = {
  FORBIDDEN: [403, "Solo la administración puede gestionar el equipo."],
  SUPER_ADMIN_REQUIRED: [403, "Solo la administración general puede otorgar o cambiar los roles de administración y auditoría."],
  INVALID: [422, "Revisa los datos: correo válido, nombre de al menos 3 letras y rol del equipo."],
  SELF_CHANGE: [409, "No puedes desactivar tu propia cuenta."],
  NOT_FOUND: [404, "No encontramos a esa persona en el equipo."],
  RNPI_REQUIRED: [422, "Para marcar el registro como verificado, escribe el número de registro de prestador."],
};

function translate(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  for (const code of ["SUPER_ADMIN_REQUIRED", "SELF_CHANGE", "RNPI_REQUIRED"] as const) if (msg.includes(code)) throw new TeamError(code);
  if (msg.includes("ADMIN_ONLY")) throw new TeamError("FORBIDDEN");
  if (/STAFF_ROLE_INVALID|EMAIL_INVALID|NAME_INVALID|PROFESSION_REQUIRED/.test(msg)) throw new TeamError("INVALID");
  throw e;
}

export interface TeamMember {
  userId: string;
  email: string;
  displayName: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  roles: string[];
  profession: string | null;
  rnpi: string | null;
  rnpiVerified: boolean;
  specialties: string[];
  acceptsMinors: boolean;
  canPrescribe: boolean;
  hasMfa: boolean;
}

interface Row {
  user_id: string; email: string; display_name: string; is_active: boolean; last_login_at: Date | null; roles: string[];
  profession: string | null; rnpi_number: string | null; rnpi_verified: boolean | null; specialties: string[] | null;
  accepts_minors: boolean | null; can_prescribe: boolean | null; has_mfa: boolean;
}

export async function listTeam(ctx: TeamCtx): Promise<TeamMember[]> {
  try {
    const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<Row[]>`SELECT * FROM platform.staff_directory()`);
    return rows.map((r) => ({
      userId: r.user_id, email: r.email, displayName: r.display_name, isActive: r.is_active, lastLoginAt: r.last_login_at, roles: r.roles,
      profession: r.profession, rnpi: r.rnpi_number, rnpiVerified: !!r.rnpi_verified, specialties: r.specialties ?? [],
      acceptsMinors: !!r.accepts_minors, canPrescribe: !!r.can_prescribe, hasMfa: r.has_mfa,
    }));
  } catch (e) {
    translate(e);
  }
}

export async function registerMember(ctx: TeamCtx, raw: unknown): Promise<string> {
  const parsed = StaffInput.safeParse(raw);
  if (!parsed.success) {
    throw new TeamError(parsed.error.issues.some((i) => i.message === "RNPI_REQUIRED") ? "RNPI_REQUIRED" : "INVALID");
  }
  const v = parsed.data;
  if (SUPER_ONLY_ROLES.includes(v.role) && ctx.role !== "SUPER_ADMIN") throw new TeamError("SUPER_ADMIN_REQUIRED");
  const clinical = isClinicalRole(v.role);
  try {
    return await withRlsContext(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT platform.register_staff(
          ${v.email}::citext, ${v.name}, ${v.role}::platform."UserRole",
          ${clinical ? professionByRole[v.role as keyof typeof professionByRole] : null}, ${clinical && v.rnpi ? v.rnpi : null},
          ${clinical && v.rnpiVerified}, ${clinical ? v.specialties : []}::text[],
          ${clinical && v.acceptsMinors}, ${clinical && v.canPrescribe}) AS id`;
      const id = rows[0]!.id;
      await appendAudit(tx, {
        module: "SECURITY_ACCESS", action: "STAFF_REGISTERED", entityType: "user", entityId: id,
        metadata: { role: v.role, rnpiVerified: clinical && v.rnpiVerified },
      });
      return id;
    });
  } catch (e) {
    translate(e);
  }
}

export async function setMemberActive(ctx: TeamCtx, userId: string, active: boolean): Promise<void> {
  const id = z.uuid().parse(userId);
  try {
    await withRlsContext(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT platform.set_staff_active(${id}::uuid, ${active}) AS ok`;
      if (!rows[0]?.ok) throw new TeamError("NOT_FOUND");
      await appendAudit(tx, {
        module: "SECURITY_ACCESS", action: active ? "STAFF_ACTIVATED" : "STAFF_DEACTIVATED", entityType: "user", entityId: id,
      });
    });
  } catch (e) {
    if (e instanceof TeamError) throw e;
    translate(e);
  }
}

