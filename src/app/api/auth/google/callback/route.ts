import { type NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";
import type { UserRole } from "@/generated/prisma/enums";
import { completeGoogle, googleConfig, sameSiteRedirectHtml } from "@/modules/identity/infrastructure/google";
import { authService } from "@/modules/identity/application/auth-service";
import { requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";

interface LookupRow {
  user_id: string;
  is_active: boolean;
  display_name: string;
  roles: string[];
  mfa_methods: string[];
}

const html = (to: string) =>
  new NextResponse(sameSiteRedirectHtml(to), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/**
 * Vuelta desde Google. Si el correo verificado corresponde a una cuenta
 * activa, entrega sesión (o pide segundo factor si el rol lo exige). Si no
 * existe cuenta, envía a crearla: Google no crea cuentas por sí solo.
 */
export async function GET(req: NextRequest) {
  const cfg = googleConfig();
  const fail = (motivo: string) => {
    const r = html(`/ingresar?motivo=${motivo}`);
    r.cookies.delete(COOKIE.oidc);
    return r;
  };
  if (!cfg) return fail("google-no-disponible");
  if (req.nextUrl.searchParams.get("error")) return fail("google-cancelado");
  try {
    const id = await completeGoogle(
      cfg,
      { code: req.nextUrl.searchParams.get("code"), state: req.nextUrl.searchParams.get("state") },
      req.cookies.get(COOKIE.oidc)?.value,
    );
    const rows = await prisma.$queryRaw<LookupRow[]>`SELECT * FROM platform.auth_lookup(${id.email}::citext)`;
    const u = rows[0];
    if (!u) return fail("google-sin-cuenta");
    if (!u.is_active || u.roles.length === 0) return fail("cuenta-inactiva");
    const r = await authService().afterPrimaryFactor(u.user_id, u.roles as UserRole[], u.display_name, u.mfa_methods, ["google"], requestMeta(req));
    if (r.kind === "session") {
      const res = setSessionCookies(html(homeByRole[r.session.claims.role]), r.session);
      res.cookies.delete(COOKIE.oidc);
      return res;
    }
    const res = html(`/ingresar?paso=${r.kind === "mfa" ? "mfa" : "mfa-enrolar"}`);
    res.cookies.set(COOKIE.mfa, r.challenge, cookieOptions("mfa", 10 * 60));
    res.cookies.delete(COOKIE.oidc);
    return res;
  } catch (e) {
    console.error("[google]", e instanceof Error ? e.message : e);
    return fail("google-error");
  }
}
