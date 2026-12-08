import { type NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { homeByRole } from "@/lib/security/rbac";
import type { UserRole } from "@/generated/prisma/enums";
import { completeGoogle, GOOGLE_SIGNUP_TTL, googleConfig, sameSiteRedirectHtml } from "@/modules/identity/infrastructure/google";
import { signChallengeToken } from "@/lib/security/jwt";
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
 * existe cuenta y viene del público, guarda la identidad verificada y lleva a
 * completar el registro (sin contraseña). El equipo no se autoregistra.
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
    if (!u) {
      // El equipo lo habilita administración; el público completa su registro sin contraseña.
      if (id.perfil === "equipo") return fail("google-sin-cuenta-equipo");
      const res = html(`/registro?google=1${id.plan ? `&plan=${encodeURIComponent(id.plan)}` : ""}`);
      res.cookies.set(
        COOKIE.googleSignup,
        await signChallengeToken("google_signup", { email: id.email, name: id.name, sub: id.sub, ...(id.plan ? { plan: id.plan } : {}) }, GOOGLE_SIGNUP_TTL),
        cookieOptions("googleSignup", GOOGLE_SIGNUP_TTL),
      );
      res.cookies.delete(COOKIE.oidc);
      return res;
    }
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
