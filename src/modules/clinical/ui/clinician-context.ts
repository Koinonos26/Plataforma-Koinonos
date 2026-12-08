import { redirect } from "next/navigation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { can, type Permission } from "@/lib/security/rbac";
import type { ClinicianCtx } from "../application/chart-service";

/** Sesión del portal clínico (el proxy ya exigió clinical.agenda; esto es defensa adicional). */
export async function clinicianContext(permission: Permission = "clinical.agenda"): Promise<{
  ctx: ClinicianCtx;
  name: string;
  role: string;
  can: (p: Permission) => boolean;
}> {
  const s = await getSession();
  if (!s) redirect("/ingresar?next=/clinico");
  if (!can(s.role, permission)) redirect("/clinico");
  return { ctx: { userId: s.sub, role: s.role }, name: s.name, role: s.role, can: (p) => can(s.role, p) };
}
