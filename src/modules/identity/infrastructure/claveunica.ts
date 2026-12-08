/**
 * ClaveÚnica (OpenID Connect, Secretaría de Gobierno Digital).
 *
 * Desactivado por defecto (flag integrations.claveunica): requiere convenio y
 * credenciales del integrador. Endpoints según la Guía Técnica de Integración
 * vigente (verificar al firmar el convenio):
 *   authorize  https://accounts.claveunica.gob.cl/openid/authorize/
 *   token      https://accounts.claveunica.gob.cl/openid/token/
 *   userinfo   https://accounts.claveunica.gob.cl/openid/userinfo/  (POST, Bearer)
 * Alcances: "openid run name". El RUN llega en RolUnico { numero, DV }.
 *
 * Protección: state y nonce aleatorios en un token firmado (cookie k_oidc,
 * SameSite=Lax porque la vuelta viene desde otro sitio).
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { signChallengeToken, verifyChallengeToken } from "@/lib/security/jwt";
import { isValidRut, normalizeRut } from "@/lib/security/rut";

const BASE = "https://accounts.claveunica.gob.cl/openid";

export interface ClaveUnicaConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function claveUnicaConfig(env: NodeJS.ProcessEnv = process.env): ClaveUnicaConfig | null {
  const { CLAVEUNICA_CLIENT_ID: clientId, CLAVEUNICA_CLIENT_SECRET: clientSecret } = env;
  const redirectUri = env.CLAVEUNICA_REDIRECT_URI?.replace("${APP_URL}", env.APP_URL ?? "");
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
}

const OidcState = z.object({ state: z.string().min(16), nonce: z.string().min(16) });

export async function buildAuthorizeUrl(cfg: ClaveUnicaConfig): Promise<{ url: string; stateToken: string }> {
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const url = new URL(`${BASE}/authorize/`);
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid run name");
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  return { url: url.toString(), stateToken: await signChallengeToken("oidc", { state, nonce }, 10 * 60) };
}

const UserInfo = z.object({
  sub: z.string().min(1),
  RolUnico: z.object({ numero: z.union([z.number(), z.string()]), DV: z.string() }),
  name: z.object({ nombres: z.array(z.string()), apellidos: z.array(z.string()) }).optional(),
});

export interface ClaveUnicaIdentity {
  sub: string;
  rut: string;
  fullName: string;
}

/** Intercambia el código y devuelve la identidad verificada del ciudadano. */
export async function completeClaveUnica(
  cfg: ClaveUnicaConfig,
  params: { code: string | null; state: string | null },
  stateToken: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<ClaveUnicaIdentity> {
  const st = await verifyChallengeToken("oidc", stateToken, OidcState);
  if (!st || !params.code || !params.state || params.state !== st.state) throw new Error("CLAVEUNICA_STATE");

  const tokenRes = await fetchImpl(`${BASE}/token/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
      code: params.code,
      state: params.state,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!tokenRes.ok) throw new Error(`CLAVEUNICA_TOKEN_${tokenRes.status}`);
  const tok = z.object({ access_token: z.string(), id_token: z.string().optional() }).parse(await tokenRes.json());

  const infoRes = await fetchImpl(`${BASE}/userinfo/`, {
    method: "POST",
    headers: { authorization: `Bearer ${tok.access_token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!infoRes.ok) throw new Error(`CLAVEUNICA_USERINFO_${infoRes.status}`);
  const info = UserInfo.parse(await infoRes.json());
  const rut = `${info.RolUnico.numero}-${info.RolUnico.DV}`;
  if (!isValidRut(rut)) throw new Error("CLAVEUNICA_RUT");
  return {
    sub: info.sub,
    rut: normalizeRut(rut),
    fullName: [...(info.name?.nombres ?? []), ...(info.name?.apellidos ?? [])].join(" ").trim(),
  };
}
