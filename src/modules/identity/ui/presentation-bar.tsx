import Link from "next/link";
import { cookies } from "next/headers";
import { ViewAsToken, presentationEnabled } from "@/modules/identity/application/presentation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";
import { verifyChallengeToken } from "@/lib/security/jwt";
import { ViewAsButton } from "./view-as-button";

/** Barra superior del modo presentación: muestra el perfil actual y permite cambiarlo. */
export async function PresentationBar() {
  if (!presentationEnabled()) return null;
  const s = await getSession();
  if (!s) return null;
  const owner = await verifyChallengeToken("view_as", (await cookies()).get(COOKIE.viewAs)?.value, ViewAsToken);
  if (!owner && s.role !== "ADMIN" && s.role !== "SUPER_ADMIN") return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 bg-koinonos-primary px-4 py-2 text-sm text-white">
      <span><strong>Modo presentación</strong>{owner ? <> · viendo como {s.name}</> : null}</span>
      <Link href="/presentacion" className="rounded bg-white px-3 py-1 font-semibold text-koinonos-primary">Cambiar de perfil</Link>
      {owner && <ViewAsButton cuenta="propia" variant="ghost">Volver a mi cuenta</ViewAsButton>}
    </div>
  );
}
