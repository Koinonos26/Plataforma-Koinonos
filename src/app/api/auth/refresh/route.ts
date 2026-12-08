import { type NextRequest, NextResponse } from "next/server";
import { AuthError, authService } from "@/modules/identity/application/auth-service";
import { clearSessionCookies, handler, requestMeta, setSessionCookies } from "@/modules/identity/infrastructure/next-session";
import { COOKIE } from "@/lib/security/cookies";

/** Solo rutas internas: evita redirecciones abiertas. */
function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : "/portal";
}

/**
 * GET: renovación durante la navegación (el proxy redirige aquí cuando el JWT
 * venció). Con SameSite=Strict, un sitio externo no puede provocarla con las
 * cookies del usuario.
 */
export async function GET(req: NextRequest) {
  const next = safeNext(req.nextUrl.searchParams.get("next"));
  try {
    const s = await authService().refresh(req.cookies.get(COOKIE.refresh)?.value, requestMeta(req));
    return setSessionCookies(NextResponse.redirect(new URL(next, req.url)), s);
  } catch (e) {
    const login = new URL("/ingresar", req.url);
    login.searchParams.set("next", next);
    if (e instanceof AuthError && e.code === "SESSION_REUSED") login.searchParams.set("motivo", "sesion-revocada");
    return clearSessionCookies(NextResponse.redirect(login));
  }
}

/** POST: renovación silenciosa desde el cliente (fetch con CSRF). */
export const POST = handler(async (req) => {
  try {
    const s = await authService().refresh(req.cookies.get(COOKIE.refresh)?.value, requestMeta(req));
    return setSessionCookies(NextResponse.json({ ok: true }), s);
  } catch (e) {
    if (e instanceof AuthError) return clearSessionCookies(NextResponse.json({ error: e.code }, { status: 401 }));
    throw e;
  }
});
