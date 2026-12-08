/**
 * Ingreso con Google (OpenID Connect, flujo de código con PKCE).
 *
 * Se activa solo si existen GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET. La URL
 * de vuelta es {APP_URL}/api/auth/google/callback y debe estar registrada en
 * Google Cloud. Google no crea cuentas en KOINONOS: el correo verificado debe
 * corresponder a una cuenta existente (o, solo en pruebas, a uno de los
 * correos de GOOGLE_STAGING_ADMIN_EMAILS, que el build crea como ADMIN).
 *
 * Protección: state, nonce y verificador PKCE en un token firmado (cookie
 * k_oidc, SameSite=Lax porque la vuelta viene desde otro sitio).
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { signChallengeToken, verifyChallengeToken } from "@/lib/security/jwt";

const AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function googleConfig(env: NodeJS.ProcessEnv = process.env): GoogleConfig | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, APP_URL } = env;
  if (!clientId || !clientSecret || !APP_URL) return null;
  return { clientId, clientSecret, redirectUri: `${APP_URL.replace(/\/$/, "")}/api/auth/google/callback` };
}

const GoogleState = z.object({
  state: z.string().min(16),
  nonce: z.string().min(16),
  verifier: z.string().min(43),
  /** Pestaña desde la que se inició: el equipo no se autoregistra. */
  perfil: z.enum(["publico", "equipo"]).default("publico"),
  /** Plan elegido antes de crear la cuenta, para retomarlo después. */
  plan: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
});

export interface GoogleStart {
  perfil?: "publico" | "equipo";
  plan?: string;
}

export async function buildGoogleAuthorizeUrl(cfg: GoogleConfig, start: GoogleStart = {}): Promise<{ url: string; stateToken: string }> {
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(AUTHORIZE);
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return { url: url.toString(), stateToken: await signChallengeToken(
    "oidc",
    { state, nonce, verifier, perfil: start.perfil ?? "publico", ...(start.plan && /^[A-Za-z0-9_-]{1,40}$/.test(start.plan) ? { plan: start.plan } : {}) },
    10 * 60,
  ) };
}

const UserInfo = z.object({
  sub: z.string().min(1),
  email: z.email(),
  email_verified: z.boolean(),
  name: z.string().optional(),
});

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  perfil: "publico" | "equipo";
  plan?: string;
}

/** Intercambia el código y devuelve el correo verificado de la cuenta Google. */
export async function completeGoogle(
  cfg: GoogleConfig,
  params: { code: string | null; state: string | null },
  stateToken: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleIdentity> {
  const st = await verifyChallengeToken("oidc", stateToken, GoogleState);
  if (!st || !params.code || !params.state || params.state !== st.state) throw new Error("GOOGLE_STATE");

  const tokenRes = await fetchImpl(TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
      code: params.code,
      code_verifier: st.verifier,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!tokenRes.ok) throw new Error(`GOOGLE_TOKEN_${tokenRes.status}`);
  const tok = z.object({ access_token: z.string() }).parse(await tokenRes.json());

  const infoRes = await fetchImpl(USERINFO, {
    headers: { authorization: `Bearer ${tok.access_token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!infoRes.ok) throw new Error(`GOOGLE_USERINFO_${infoRes.status}`);
  const info = UserInfo.parse(await infoRes.json());
  if (!info.email_verified) throw new Error("GOOGLE_EMAIL_NOT_VERIFIED");
  return { sub: info.sub, email: info.email.toLowerCase(), name: info.name ?? info.email, perfil: st.perfil, plan: st.plan };
}

/**
 * Respuesta HTML que navega a `to` desde nuestro propio sitio. Las cookies de
 * sesión son SameSite=Strict: en una redirección que viene de Google el
 * navegador no las enviaría y el portal pediría ingresar de nuevo.
 */
export function sameSiteRedirectHtml(to: string): string {
  const safe = to.replace(/[^A-Za-z0-9/_\-?=&.%]/g, "");
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safe}"><title>Ingresando…</title></head><body><p>Ingresando… Si no avanza, <a href="${safe}">haz clic aquí</a>.</p></body></html>`;
}

/** Identidad Google de una persona nueva, firmada en la cookie k_gsu. */
export const GoogleSignup = z.object({ email: z.email(), name: z.string().max(200), sub: z.string().min(1), plan: z.string().optional() });
export type GoogleSignup = z.infer<typeof GoogleSignup>;
export const GOOGLE_SIGNUP_TTL = 30 * 60;
