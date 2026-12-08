import { notFound, redirect } from "next/navigation";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { mySchools } from "@/modules/education/application/school-service";

/** Sesión con permiso de colegio y el colegio pedido (404 si no es suyo). */
export async function loadSchool(schoolId: string, path: string) {
  const s = await getSession();
  if (!s) redirect(`/ingresar?next=${encodeURIComponent(path)}`);
  if (!can(s.role, "school.dashboard")) redirect("/");
  const ctx = { userId: s.sub, role: s.role };
  const school = (await mySchools(ctx)).find((x) => x.id === schoolId);
  if (!school) notFound();
  return { s, ctx, school, isStaff: s.role === "ADMIN" || s.role === "SUPER_ADMIN" };
}
