import { type NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { lookupHash } from "@/lib/security/crypto";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";
import { flag } from "@/lib/flags";
import type { UserRole } from "@/generated/prisma/enums";
import { claveUnicaConfig, completeClaveUnica } from "@/modules/identity/infrastructure/claveunica";
import { authService } from "@/modules/identity/application/auth-service";
import { requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";

/**
 * Vuelta desde ClaveÚnica. Si el RUN corresponde a una cuenta existente, la
 * liga y entrega sesión (o pide segundo factor si el rol lo exige). Si no
 * existe cuenta, envía al registro: ClaveÚnica no crea cuentas por sí sola.
 */
export async function GET(req: NextRequest) {
  const cfg = claveUnicaConfig();
  const fail = (motivo: string) => {
    const r = NextResponse.redirect(new URL(`/ingresar?motivo=${motivo}`, req.url));
    r.cookies.delete(COOKIE.oidc);
    return r;
  };
  if (!(await flag("integrations.claveunica")) || !cfg) return fail("claveunica-no-disponible");
  try {
    const id = await completeClaveUnica(
      cfg,
      { code: req.nextUrl.searchParams.get("code"), state: req.nextUrl.searchParams.get("state") },
      req.cookies.get(COOKIE.oidc)?.value,
    );
    const rows = await prisma.$queryRaw<{ id: string | null }[]>`
      SELECT platform.auth_lookup_claveunica(${id.sub}, ${lookupHash(id.rut, "rut")}) AS id`;
    const userId = rows[0]?.id;
    if (!userId) return fail("claveunica-sin-cuenta");
    await prisma.$executeRaw`SELECT platform.auth_link_claveunica(${userId}::uuid, ${id.sub})`;
    const users = await prisma.$queryRaw<{ is_active: boolean; display_name: string; roles: string[]; mfa_methods: string[] }[]>`
      SELECT * FROM platform.auth_lookup_id(${userId}::uuid)`;
    const u = users[0];
    if (!u?.is_active || u.roles.length === 0) return fail("cuenta-inactiva");
    const r = await authService().afterPrimaryFactor(userId, u.roles as UserRole[], u.display_name, u.mfa_methods, ["claveunica"], requestMeta(req));
    if (r.kind === "session") {
      const res = setSessionCookies(NextResponse.redirect(new URL(homeByRole[r.session.claims.role], req.url)), r.session);
      res.cookies.delete(COOKIE.oidc);
      return res;
    }
    const res = NextResponse.redirect(new URL(`/ingresar?paso=${r.kind === "mfa" ? "mfa" : "mfa-enrolar"}`, req.url));
    res.cookies.set(COOKIE.mfa, r.challenge, cookieOptions("mfa", 10 * 60));
    res.cookies.delete(COOKIE.oidc);
    return res;
  } catch (e) {
    console.error("[claveunica]", e instanceof Error ? e.message : e);
    return fail("claveunica-error");
  }
}
