import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { buildGoogleAuthorizeUrl, completeGoogle, googleConfig, sameSiteRedirectHtml } from "@/modules/identity/infrastructure/google";

beforeAll(() => {
  process.env.JWT_SIGNING_KEY_BASE64 = randomBytes(32).toString("base64");
});

const cfg = { clientId: "cid", clientSecret: "secret", redirectUri: "https://k.vercel.app/api/auth/google/callback" };

function fakeFetch(info: Record<string, unknown>, calls: { url: string; body?: string }[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? String(init.body) : undefined });
    if (String(url).includes("/token")) return new Response(JSON.stringify({ access_token: "at" }), { status: 200 });
    return new Response(JSON.stringify(info), { status: 200 });
  }) as typeof fetch;
}

describe("ingreso con Google", () => {
  it("solo se activa con id, secreto y APP_URL", () => {
    expect(googleConfig({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(googleConfig({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", APP_URL: "https://k.vercel.app/" } as unknown as NodeJS.ProcessEnv)?.redirectUri)
      .toBe("https://k.vercel.app/api/auth/google/callback");
  });

  it("flujo completo con PKCE y correo verificado", async () => {
    const { url, stateToken } = await buildGoogleAuthorizeUrl(cfg);
    const u = new URL(url);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("openid email profile");
    const calls: { url: string; body?: string }[] = [];
    const id = await completeGoogle(cfg, { code: "c", state: u.searchParams.get("state") }, stateToken,
      fakeFetch({ sub: "1", email: "Persona@Example.com", email_verified: true, name: "Persona" }, calls));
    expect(id).toEqual({ sub: "1", email: "persona@example.com", name: "Persona", perfil: "publico", plan: undefined });
    expect(calls[0]!.body).toContain("code_verifier=");
  });

  it("conserva la pestaña y el plan elegidos a través de Google", async () => {
    const { url, stateToken } = await buildGoogleAuthorizeUrl(cfg, { perfil: "equipo", plan: "S2" });
    const state = new URL(url).searchParams.get("state");
    const id = await completeGoogle(cfg, { code: "c", state }, stateToken,
      fakeFetch({ sub: "2", email: "a@b.cl", email_verified: true }));
    expect(id.perfil).toBe("equipo");
    expect(id.plan).toBe("S2");
  });

  it("rechaza state distinto y correo no verificado", async () => {
    const { url, stateToken } = await buildGoogleAuthorizeUrl(cfg);
    const state = new URL(url).searchParams.get("state");
    await expect(completeGoogle(cfg, { code: "c", state: "otro-state-0000000000" }, stateToken, fakeFetch({}))).rejects.toThrow("GOOGLE_STATE");
    await expect(completeGoogle(cfg, { code: "c", state }, stateToken,
      fakeFetch({ sub: "1", email: "a@b.cl", email_verified: false }))).rejects.toThrow("GOOGLE_EMAIL_NOT_VERIFIED");
  });

  it("la página de paso no permite inyectar HTML", () => {
    const h = sameSiteRedirectHtml('/admin"><script>alert(1)</script>');
    expect(h).not.toContain("<script>");
    expect(h).toContain('url=/admin');
  });
});
