import { cookies } from "next/headers";
import { DEMO_ACCOUNTS, ViewAsToken, presentationEnabled } from "@/modules/identity/application/presentation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";
import { SECTIONS, catalogEntry } from "./presentation-catalog";
import { ProfileSwitcher, type SwitcherGroup } from "./profile-switcher";

/** Barra superior del modo presentación: perfil activo, cambio rápido de perfil y regreso al catálogo. */
export async function PresentationBar() {
  if (!presentationEnabled()) return null;
  const s = await getSession();
  if (!s) return null;
  const owner = await verifyChallengeToken("view_as", (await cookies()).get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner && s.role !== "ADMIN" && s.role !== "SUPER_ADMIN") return null;

  const entries = DEMO_ACCOUNTS.map((a) => ({ local: a.local, entry: catalogEntry(a.local, a.label, a.area, a.shows) }));
  const groups: SwitcherGroup[] = SECTIONS.map((sec) => ({
    title: sec.title,
    options: entries.filter((e) => e.entry.section === sec.id).map((e) => ({ local: e.local, name: e.entry.name, role: e.entry.role })),
  })).filter((g) => g.options.length > 0);

  return <ProfileSwitcher activeName={owner ? s.name : `${s.name} (tu cuenta)`} ownerName={owner?.name ?? null} groups={groups} />;
}
