/**
 * Proxy de Next.js 16 (antes "middleware"). Corre antes de cada solicitud:
 *
 *  1. Content-Security-Policy con nonce por solicitud (scripts solo con nonce).
 *  2. CSRF: rutas /api que cambian estado exigen Origin propio y token de doble envío.
 *  3. Portales protegidos: sin JWT válido se intenta renovar la sesión; con
 *     JWT pero sin permiso para el portal, se envía a la página de inicio del rol.
 *
 * Esta es la primera barrera. Cada Route Handler vuelve a verificar la sesión
 * (requireSession) y PostgreSQL aplica RLS de todos modos.
 */
import { type NextRequest, NextResponse } from "next/server";
import { applyStagingEnv } from "@/lib/staging-env";
import { verifyAccessToken } from "@/lib/security/jwt";
import { allowedOrigins, checkCsrf, CSRF_HEADER, newCsrfToken } from "@/lib/security/csrf";
import { COOKIE, cookieOptions } from "@/lib/security/cookies";
import { can, homeByRole, type Permission } from "@/lib/security/rbac";

const protectedPortals: { prefix: string; permission: Permission }[] = [
  { prefix: "/portal", permission: "patient.portal" },
  { prefix: "/clinico", permission: "clinical.agenda" },
  { prefix: "/sala", permission: "video.join" },
  { prefix: "/institucional", permission: "school.dashboard" },
  { prefix: "/admin", permission: "admin.users" },
];

/** Origen del SFU de video (wss y https) para connect-src. */
function videoOrigins(): string[] {
  const raw = process.env.LIVEKIT_URL;
  if (!raw) return [];
  try {
    const u = new URL(raw);
    const host = u.host;
    return [`wss://${host}`, `https://${host}`];
  } catch {
    return [];
  }
}

/** Pasarelas a las que el portal envía formularios o carga su página de pago. */
function paymentOrigins(): { form: string[]; mpgs: string[] } {
  const form = ["https://webpay3g.transbank.cl", "https://webpay3gint.transbank.cl"];
  const mpgs: string[] = [];
  try {
    if (process.env.BCIPAGOS_GATEWAY_HOST) mpgs.push(new URL(process.env.BCIPAGOS_GATEWAY_HOST).origin);
  } catch {
    /* host inválido: Bci Pagos queda fuera de la CSP */
  }
  return { form: [...form, ...mpgs], mpgs };
}

function buildCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // Atributos style="" de React (anchos de barras, gráficos SVG).
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    ["connect-src 'self'", ...videoOrigins(), ...paymentOrigins().mpgs].join(" "),
    // Hosted Checkout de Bci Pagos (página incrustada o modal del gateway).
    ["frame-src 'self'", ...paymentOrigins().mpgs].join(" "),
    // Trabajador de cifrado E2EE de la videoconsulta.
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    ["form-action 'self'", ...paymentOrigins().form].join(" "),
    "frame-ancestors 'none'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

export async function proxy(req: NextRequest) {
  applyStagingEnv();
  const { pathname } = req.nextUrl;

  // --- API: CSRF y nada más (cada handler valida la sesión) -----------------
  if (pathname.startsWith("/api/")) {
    const verdict = checkCsrf({
      method: req.method,
      pathname,
      origin: req.headers.get("origin"),
      referer: req.headers.get("referer"),
      cookieToken: req.cookies.get(COOKIE.csrf)?.value,
      headerToken: req.headers.get(CSRF_HEADER),
      allowedOrigins: allowedOrigins(),
    });
    if (!verdict.ok) return NextResponse.json({ error: "CSRF", reason: verdict.reason }, { status: 403 });
    return NextResponse.next();
  }

  // --- Portales protegidos ---------------------------------------------------
  const portal = protectedPortals.find((p) => pathname === p.prefix || pathname.startsWith(`${p.prefix}/`));
  if (portal) {
    const claims = await verifyAccessToken(req.cookies.get(COOKIE.access)?.value);
    if (!claims) {
      const url = req.nextUrl.clone();
      url.pathname = "/api/auth/refresh";
      url.search = `?next=${encodeURIComponent(pathname + req.nextUrl.search)}`;
      return NextResponse.redirect(url);
    }
    const allowed =
      can(claims.role, portal.permission) ||
      // El portal institucional sirve a colegios y a clientes organizacionales.
      (portal.prefix === "/institucional" && can(claims.role, "org.idok.dashboard")) ||
      // Finanzas revisa las bolsas anónimas y su glosa de factura ciega.
      (portal.prefix === "/institucional" && can(claims.role, "finance.billing") && pathname.startsWith("/institucional/organizaciones")) ||
      (portal.prefix === "/admin" && (can(claims.role, "finance.billing") || can(claims.role, "executive.panel") || can(claims.role, "audit.read")));
    if (!allowed) {
      const url = req.nextUrl.clone();
      url.pathname = homeByRole[claims.role];
      url.search = "";
      return NextResponse.redirect(url);
    }
  }

  // --- Páginas: CSP con nonce y token CSRF -----------------------------------
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  if (!req.cookies.get(COOKIE.csrf)) {
    res.cookies.set(COOKIE.csrf, newCsrfToken(), cookieOptions("csrf", 60 * 60 * 24));
  }
  return res;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|icon.png|apple-touch-icon.png|brand/|manifest.webmanifest).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
