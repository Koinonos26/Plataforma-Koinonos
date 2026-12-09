/**
 * Puente entre el servicio de autenticación y Next.js (cookies, encabezados).
 */
import { PaymentError } from "@/modules/payments/domain/payments";
import { BillingError } from "@/modules/billing-sii/application/dte-service";
import { cookies, headers } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { type AccessClaims, accessTtlSeconds, verifyAccessToken } from "@/lib/security/jwt";
import { COOKIE, cookieOptions, refreshTtlSeconds } from "@/lib/security/cookies";
import { can, type Permission } from "@/lib/security/rbac";
import { RateLimitedError } from "@/lib/security/rate-limit";
import { AuthError, authService, type RequestMeta, type SessionTokens } from "../application/auth-service";
import { AgendaError } from "@/modules/scheduling/application/db-errors";
import { ChartError } from "@/modules/clinical/application/chart-service";
import { EpisodeError } from "@/modules/clinical/application/episode-service";
import { FeaNotConfiguredError } from "@/lib/fea/provider";
import { FhirExportError } from "@/modules/clinical/application/fhir-export";
import { SchoolError } from "@/modules/education/application/school-service";
import { IdokError } from "@/modules/org-idok/application/idok-service";
import { BagError } from "@/modules/pastoral-pae/application/bag-service";
import { ProgramError } from "@/modules/ola1/application/programs-service";
import { SettlementError } from "@/modules/retention/application/monthly-service";
import { VideoNotConfiguredError } from "@/modules/telemedicine/domain/provider";

/** IP del cliente. Detrás del balanceador se confía solo en el primer salto de X-Forwarded-For. */
export function requestMeta(req: { headers: Headers }): RequestMeta {
  const xff = req.headers.get("x-forwarded-for");
  const ip = (xff?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "0.0.0.0").trim();
  return { ip, userAgent: (req.headers.get("user-agent") ?? "").slice(0, 300) };
}

export function setSessionCookies(res: NextResponse, s: SessionTokens): NextResponse {
  res.cookies.set(COOKIE.access, s.accessToken, cookieOptions("access", accessTtlSeconds()));
  res.cookies.set(COOKIE.refresh, s.refreshToken, cookieOptions("refresh", refreshTtlSeconds()));
  res.cookies.delete(COOKIE.mfa);
  return res;
}

export function clearSessionCookies(res: NextResponse): NextResponse {
  for (const name of [COOKIE.access, COOKIE.mfa, COOKIE.webauthn]) res.cookies.delete(name);
  res.cookies.set(COOKIE.refresh, "", { ...cookieOptions("refresh", 0), maxAge: 0 });
  return res;
}

/** Sesión del usuario en un Server Component (solo lectura). */
export async function getSession(): Promise<AccessClaims | null> {
  const jar = await cookies();
  return verifyAccessToken(jar.get(COOKIE.access)?.value);
}

/** Nonce CSP de la solicitud (lo fija src/proxy.ts). */
export async function cspNonce(): Promise<string | undefined> {
  return (await headers()).get("x-nonce") ?? undefined;
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly extra: Record<string, unknown> = {}) {
    super(code);
  }
}

/**
 * Exige sesión válida (y permiso) en un Route Handler.
 * `strict`: además consulta en la base si la sesión fue revocada (para acciones sensibles).
 */
export async function requireSession(
  req: NextRequest,
  opts: { permission?: Permission; strict?: boolean } = {},
): Promise<AccessClaims> {
  const claims = await verifyAccessToken(req.cookies.get(COOKIE.access)?.value);
  if (!claims) throw new HttpError(401, "UNAUTHENTICATED");
  if (opts.permission && !can(claims.role, opts.permission)) throw new HttpError(403, "FORBIDDEN");
  if (opts.strict && !(await authService().isSessionActive(claims.sid))) throw new HttpError(401, "SESSION_REVOKED");
  return claims;
}

const authStatus: Record<string, number> = {
  INVALID_CREDENTIALS: 401,
  RATE_LIMITED: 429,
  EMAIL_OR_RUT_IN_USE: 409,
  MFA_INVALID: 401,
  MFA_EXPIRED: 401,
  SESSION_INVALID: 401,
  SESSION_REUSED: 401,
  ROLE_NOT_ASSIGNED: 403,
};

const chartMessages: Record<ChartError["code"], [number, string]> = {
  NOT_FOUND: [404, "No encontramos el registro o no tienes relación de cuidado con este paciente."],
  NOT_PRACTITIONER: [403, "Tu cuenta no tiene ficha profesional activa."],
  NOT_DRAFT: [409, "La evolución ya está firmada: agrega una adenda."],
  NOT_SIGNABLE: [422, "La evolución está incompleta para firmarse."],
  NOT_SIGNED: [409, "Las adendas se agregan solo a evoluciones firmadas."],
  CANNOT_PRESCRIBE: [403, "Tu perfil no está habilitado para prescribir."],
  RNPI_REQUIRED: [403, "Necesitas RNPI verificado para emitir este documento."],
  APPOINTMENT_MISMATCH: [422, "La cita no corresponde a este paciente o profesional."],
  ALERT_TRANSITION: [409, "La alerta ya cambió de estado."],
  FEA_NOT_REQUIRED: [409, "La receta simple no requiere firma electrónica avanzada."],
  ALREADY_SIGNED: [409, "La receta ya tiene firma electrónica avanzada."],
};
const episodeMessages: Record<EpisodeError["code"], [number, string]> = {
  NOT_FOUND: [404, "No encontramos el episodio o no tienes relación de cuidado con este paciente."],
  EPISODE_ALREADY_OPEN: [409, "Este paciente ya tiene un episodio de atención abierto."],
  EPISODE_CLOSED: [409, "El episodio está cerrado. Abre uno nuevo para seguir registrando."],
  DRAFT_BY_OTHER: [409, "Otro profesional del equipo tiene un borrador abierto. Pídele que lo firme antes de escribir uno nuevo."],
  FORMULATION_INCOMPLETE: [422, "Para firmar, completa el problema actual, los factores que lo mantienen y la hipótesis integradora."],
  PLAN_INTERVENTIONS: [422, "Para firmar el plan, describe las intervenciones previstas."],
  PLAN_AGREEMENT: [422, "Para firmar el plan, confirma que lo acordaste con el paciente."],
  PLAN_GOALS: [422, "Para firmar el plan, agrega al menos un objetivo en curso."],
  GOAL_LIMIT: [409, "Ya hay 3 objetivos en curso. Cierra uno antes de agregar otro."],
  GOAL_CLOSED: [409, "Ese objetivo ya está cerrado."],
};
const fhirStatus: Record<FhirExportError["code"], number> = { NOT_FOUND: 404, NO_EXPORT: 404, INVALID_BUNDLE: 500, NOT_EXPORTABLE: 409, ALREADY_CLOSED: 409 };

/** Respuesta JSON uniforme para errores conocidos; el resto es 500 sin detalle. */
const paymentMessages: Record<PaymentError["code"], [number, string]> = {
  GATEWAY_NOT_ALLOWED: [422, "Ese medio de pago no está disponible para este plan."],
  GATEWAY_DISABLED: [503, "Ese medio de pago no está disponible en este momento."],
  PLAN_BLOCKED: [409, "Por tu triaje, este plan no se puede contratar en línea. Nuestro equipo te contactará."],
  PLAN_ACTIVE: [409, "Ya tienes este plan activo."],
  NOT_PAYABLE: [409, "Esta cuota ya no está pendiente de pago."],
  NOT_FOUND: [404, "No encontramos ese pago."],
  GATEWAY_ERROR: [502, "La pasarela de pago no respondió. Intenta de nuevo en unos minutos."],
  NO_CARD: [404, "No tienes una tarjeta inscrita."],
  REFUND_AMOUNT: [422, "El monto a devolver supera lo pagado o el pago no está pagado."],
};

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof HttpError) return NextResponse.json({ error: e.code, ...e.extra }, { status: e.status });
  if (e instanceof AgendaError) {
    const status = /NOT_FOUND|FORBIDDEN/.test(e.code) ? 404 : e.code === "CONSENT_REQUIRED" ? 412 : 409;
    return NextResponse.json({ error: e.code, message: e.userMessage }, { status });
  }
  if (e instanceof ChartError) {
    const [status, message] = chartMessages[e.code];
    return NextResponse.json({ error: e.code, message }, { status });
  }
  if (e instanceof EpisodeError) {
    const [status, message] = episodeMessages[e.code];
    return NextResponse.json({ error: e.code, message }, { status });
  }
  if (e instanceof SchoolError || e instanceof IdokError || e instanceof BagError || e instanceof SettlementError) {
    const status = { NOT_FOUND: 404, FORBIDDEN: 404, CONFLICT: 409, INVALID: 422 }[e.code];
    return NextResponse.json({ error: e.code, message: e.message === e.code ? undefined : e.message }, { status });
  }
  if (e instanceof BillingError) {
    const status = { NOT_FOUND: 404, CONFLICT: 409, INVALID: 422 }[e.code];
    return NextResponse.json({ error: e.code, message: e.message === e.code ? undefined : e.message }, { status });
  }
  if (e instanceof PaymentError) {
    const [status, message] = paymentMessages[e.code];
    return NextResponse.json({ error: e.code, message }, { status });
  }
  if (e instanceof ProgramError) {
    const status = { NOT_FOUND: 404, FORBIDDEN: 403, CONFLICT: 409, INVALID: 422, DISABLED: 503 }[e.code];
    return NextResponse.json({ error: e.code, message: e.message === e.code ? undefined : e.message }, { status });
  }
  if (e instanceof FhirExportError) return NextResponse.json({ error: e.code }, { status: fhirStatus[e.code] });
  if (e instanceof FeaNotConfiguredError) {
    return NextResponse.json({ error: "FEA_NOT_CONFIGURED", message: "La firma electrónica avanzada no está configurada en este ambiente." }, { status: 503 });
  }
  if (e instanceof VideoNotConfiguredError) {
    return NextResponse.json({ error: "VIDEO_NOT_CONFIGURED", message: "La sala de video no está configurada en este ambiente." }, { status: 503 });
  }
  if (e instanceof AuthError) {
    const res = NextResponse.json({ error: e.code }, { status: authStatus[e.code] ?? 400 });
    if (e.resetAt) res.headers.set("retry-after", String(Math.max(1, Math.ceil((e.resetAt.getTime() - Date.now()) / 1000))));
    return res;
  }
  if (e instanceof RateLimitedError) {
    const res = NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
    res.headers.set("retry-after", String(Math.max(1, Math.ceil((e.resetAt.getTime() - Date.now()) / 1000))));
    return res;
  }
  if (e && typeof e === "object" && "issues" in e) {
    return NextResponse.json({ error: "VALIDATION", issues: (e as { issues: unknown }).issues }, { status: 422 });
  }
  console.error("[api] error no controlado", e instanceof Error ? e.message : e);
  return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
}

/** Envuelve un handler con manejo de errores uniforme. */
export function handler<Ctx = unknown>(fn: (req: NextRequest, ctx: Ctx) => Promise<NextResponse>) {
  return async (req: NextRequest, ctx: Ctx) => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  };
}
