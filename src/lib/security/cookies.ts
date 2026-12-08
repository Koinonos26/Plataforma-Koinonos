/**
 * Nombres y opciones de las cookies de sesión.
 *
 *  k_at   JWT de acceso (10 min). HttpOnly, Secure, SameSite=Strict, Path=/.
 *  k_rt   Refresh token opaco (14 días). HttpOnly, Secure, SameSite=Strict,
 *         Path=/api/auth: el navegador solo lo envía al renovar o salir.
 *  k_mfa  Token de desafío MFA (5 min) entre contraseña y segundo factor.
 *  k_csrf Token CSRF de doble envío (legible por JS, SameSite=Strict).
 *  k_tri  Token del triaje anónimo (24 h), para leer el resultado y reclamarlo.
 *  k_gsu  Correo Google verificado de una persona nueva (30 min) mientras completa su registro.
 *
 * En desarrollo sobre http://localhost, "Secure" se omite para que el
 * navegador acepte las cookies; en producción siempre va.
 */
export const COOKIE = {
  access: "k_at",
  refresh: "k_rt",
  mfa: "k_mfa",
  csrf: "k_csrf",
  triage: "k_tri",
  oidc: "k_oidc",
  /** Identidad Google verificada de quien aún no tiene cuenta (30 min), para completar el registro. */
  googleSignup: "k_gsu",
  /** Modo presentación (solo pruebas): identidad del administrador que recorre perfiles de demostración. */
  viewAs: "k_vc",
  webauthn: "k_wa",
  /** Aviso suave de "ya respondiste" en la encuesta IDOK (no identifica a nadie). */
  idok: "k_idok",
} as const;

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "strict" | "lax";
  path: string;
  maxAge: number;
}

const secure = () => process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https://");

export function cookieOptions(name: keyof typeof COOKIE, maxAgeSeconds: number): CookieOptions {
  return {
    httpOnly: name !== "csrf",
    secure: secure(),
    // ClaveÚnica vuelve desde otro sitio: su cookie de estado necesita Lax.
    sameSite: name === "oidc" ? "lax" : "strict",
    path: name === "refresh" ? "/api/auth" : "/",
    maxAge: maxAgeSeconds,
  };
}

export const refreshTtlSeconds = (): number => Number(process.env.REFRESH_TTL_DAYS ?? 14) * 24 * 60 * 60;
