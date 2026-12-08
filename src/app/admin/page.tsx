import { redirect } from "next/navigation";
import { can } from "@/lib/security/rbac";
import { getSession } from "@/modules/identity/infrastructure/next-session";

export default async function AdminHome() {
  const s = await getSession();
  if (s && !can(s.role, "admin.users") && can(s.role, "finance.billing")) redirect("/admin/liquidaciones");
  redirect("/admin/operaciones");
}
