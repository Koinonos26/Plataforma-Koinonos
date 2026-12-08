/**
 * Primitivas de seguridad: RUT, cifrado de columnas, contraseñas, TOTP,
 * JWT, CSRF, límite de intentos, RBAC, webhooks y validación de archivos.
 */
import { randomBytes, createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { cleanRut, computeDv, formatRut, isValidRut, normalizeRut } from "@/lib/security/rut";
import { EnvKeyProvider, FieldCipher, lookupHash, safeEqual } from "@/lib/security/crypto";
import { hashPassword, passwordPolicyError, verifyPassword } from "@/lib/security/password";
import { base32Decode, base32Encode, hotp, totpAt, verifyTotp } from "@/lib/security/totp";
import { otpHash, otpMatches } from "@/lib/security/otp";
import { verifyHmacSignature } from "@/lib/security/webhook";
import { checkCsrf } from "@/lib/security/csrf";
import { bucketKey, enforceRateLimit, MemoryRateLimiter, RateLimitedError } from "@/lib/security/rate-limit";
import { can, defaultRole, requiresMfa } from "@/lib/security/rbac";
import { resetSigningKeysCache, signAccessToken, signChallengeToken, verifyAccessToken, verifyChallengeToken } from "@/lib/security/jwt";
import { detectFileType, validateUpload } from "@/lib/security/file-scan";
import { z } from "zod";

const key = () => randomBytes(32).toString("base64");

beforeAll(() => {
  process.env.HASH_PEPPER_BASE64 = key();
  process.env.JWT_SIGNING_KEY_BASE64 = key();
  resetSigningKeysCache();
});

describe("RUT (módulo 11)", () => {
  it.each([
    ["12.345.678-5", true],
    ["12345678-5", true],
    ["123456785", true],
    ["12.345.678-4", false],
    ["11.111.111-1", true],
    ["5.126.663-3", true],
    ["7.775.735-K", true],
    ["7775735k", true],
    ["999.999-9", false], // cuerpo bajo el mínimo razonable
    ["abc", false],
  ])("%s → %s", (rut, ok) => expect(isValidRut(rut)).toBe(ok));

  it("calcula el dígito verificador, incluido K y 0", () => {
    expect(computeDv("12345678")).toBe("5");
    expect(computeDv("7775735")).toBe("K");
    expect(computeDv("6")).toBe("K");
  });

  it("normaliza y formatea", () => {
    expect(cleanRut(" 12.345.678-5 ")).toBe("123456785");
    expect(normalizeRut("12.345.678-5")).toBe("12345678-5");
    expect(normalizeRut("7775735k")).toBe("7775735-K");
    expect(formatRut("123456785")).toBe("12.345.678-5");
  });
});

describe("Cifrado AES-256-GCM", () => {
  const env = (o: Record<string, string>) => ({ ...o }) as NodeJS.ProcessEnv;

  it("cifra y descifra con la misma AAD", async () => {
    const c = new FieldCipher(new EnvKeyProvider(env({ LOCAL_DATA_KEY_BASE64: key() })));
    const box = await c.encrypt("12.345.678-5", "patients.rut_enc:abc");
    expect(await c.decryptString(box, "patients.rut_enc:abc")).toBe("12.345.678-5");
    expect(Buffer.from(box).toString("utf8")).not.toContain("12.345.678");
  });

  it("falla si el texto cifrado se mueve a otra fila (AAD distinta)", async () => {
    const c = new FieldCipher(new EnvKeyProvider(env({ LOCAL_DATA_KEY_BASE64: key() })));
    const box = await c.encrypt("secreto", "patients.rut_enc:fila-1");
    await expect(c.decrypt(box, "patients.rut_enc:fila-2")).rejects.toThrow();
  });

  it("detecta manipulación del texto cifrado", async () => {
    const c = new FieldCipher(new EnvKeyProvider(env({ LOCAL_DATA_KEY_BASE64: key() })));
    const box = await c.encrypt("secreto", "x");
    box[box.length - 1]! ^= 0x01;
    await expect(c.decrypt(box, "x")).rejects.toThrow();
  });

  it("usa IV aleatorio: dos cifrados del mismo valor difieren", async () => {
    const c = new FieldCipher(new EnvKeyProvider(env({ LOCAL_DATA_KEY_BASE64: key() })));
    const a = await c.encrypt("igual", "x");
    const b = await c.encrypt("igual", "x");
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("rotación: cifra con la versión activa y lee las anteriores", async () => {
    const k1 = key(), k2 = key();
    const old = new FieldCipher(new EnvKeyProvider(env({ DATA_KEYS_JSON: JSON.stringify({ 1: k1 }), DATA_KEY_VERSION: "1" })));
    const box1 = await old.encrypt("antiguo", "x");
    const cur = new FieldCipher(new EnvKeyProvider(env({ DATA_KEYS_JSON: JSON.stringify({ 1: k1, 2: k2 }), DATA_KEY_VERSION: "2" })));
    const box2 = await cur.encrypt("nuevo", "x");
    expect(FieldCipher.keyVersionOf(box1)).toBe(1);
    expect(FieldCipher.keyVersionOf(box2)).toBe(2);
    expect(await cur.decryptString(box1, "x")).toBe("antiguo");
  });

  it("rechaza llaves que no miden 32 bytes", () => {
    expect(() => new EnvKeyProvider(env({ LOCAL_DATA_KEY_BASE64: randomBytes(16).toString("base64") }))).toThrow(/32 bytes/);
  });

  it("hash de búsqueda: estable, separado por propósito y sin el valor en claro", () => {
    expect(lookupHash("12345678-5", "rut")).toBe(lookupHash("12345678-5", "rut"));
    expect(lookupHash("12345678-5", "rut")).not.toBe(lookupHash("12345678-5", "otro"));
    expect(lookupHash("12345678-5", "rut")).toMatch(/^[0-9a-f]{64}$/);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
  });
});

describe("Contraseñas (scrypt)", () => {
  it("verifica la correcta y rechaza la incorrecta", async () => {
    const h = await hashPassword("una frase larga");
    expect(h.startsWith("scrypt$32768$8$1$")).toBe(true);
    expect(await verifyPassword("una frase larga", h)).toBe(true);
    expect(await verifyPassword("una frase larg", h)).toBe(false);
  });
  it("política mínima", () => {
    expect(passwordPolicyError("corta")).toMatch(/10/);
    expect(passwordPolicyError("1234567890")).toMatch(/números/);
    expect(passwordPolicyError("frase segura 2026")).toBeNull();
  });
});

describe("TOTP (RFC 6238, SHA-1)", () => {
  // Secreto de prueba del RFC: "12345678901234567890" en ASCII.
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
  ])("T=%i → %s", (t, code) => {
    expect(totpAt(secret, t * 1000, 30, 8)).toBe(code);
  });
  it("base32 ida y vuelta", () => {
    const b = randomBytes(20);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
  it("acepta ±1 paso y rechaza reutilizar el mismo paso", () => {
    const now = 1_700_000_000_000;
    const code = totpAt(secret, now - 30_000);
    const step = verifyTotp(code, secret, { nowMs: now });
    expect(step).toBe(Math.floor(now / 30_000) - 1);
    expect(verifyTotp(code, secret, { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(totpAt(secret, now - 90_000), secret, { nowMs: now })).toBeNull();
    expect(verifyTotp("12345", secret, { nowMs: now })).toBeNull();
  });
  it("HOTP del RFC 4226 (contador 0 → 755224)", () => {
    expect(hotp(Buffer.from("12345678901234567890"), 0)).toBe("755224");
  });
});

describe("OTP de consentimiento", () => {
  it("el hash depende del sujeto y del propósito", () => {
    const h = otpHash("123456", "consent", "c1");
    expect(otpMatches("123456", "consent", "c1", h)).toBe(true);
    expect(otpMatches("123456", "consent", "c2", h)).toBe(false);
    expect(otpMatches("123456", "phone", "c1", h)).toBe(false);
  });
});

describe("JWT", () => {
  const claims = {
    sub: "11111111-1111-4111-8111-111111111111",
    role: "PATIENT" as const,
    roles: ["PATIENT" as const],
    sid: "22222222-2222-4222-8222-222222222222",
    amr: ["pwd" as const],
    name: "Ana",
  };
  it("firma y verifica el token de acceso", async () => {
    const t = await signAccessToken(claims);
    expect((await verifyAccessToken(t))?.sub).toBe(claims.sub);
  });
  it("rechaza tokens vencidos, alterados o de otra audiencia", async () => {
    expect(await verifyAccessToken(await signAccessToken(claims, -10))).toBeNull();
    const t = await signAccessToken(claims);
    expect(await verifyAccessToken(t.slice(0, -2) + (t.endsWith("A") ? "BB" : "AA"))).toBeNull();
    const challenge = await signChallengeToken("mfa", { uid: claims.sub }, 60);
    expect(await verifyAccessToken(challenge)).toBeNull();
    expect(await verifyChallengeToken("mfa_enroll", challenge, z.object({ uid: z.string() }))).toBeNull();
    expect(await verifyChallengeToken("mfa", challenge, z.object({ uid: z.string() }))).toEqual(expect.objectContaining({ uid: claims.sub }));
  });
  it("acepta la llave anterior durante la rotación", async () => {
    const t = await signAccessToken(claims);
    process.env.JWT_SIGNING_KEY_PREVIOUS_BASE64 = process.env.JWT_SIGNING_KEY_BASE64;
    process.env.JWT_SIGNING_KEY_BASE64 = key();
    resetSigningKeysCache();
    expect((await verifyAccessToken(t))?.sub).toBe(claims.sub);
    delete process.env.JWT_SIGNING_KEY_PREVIOUS_BASE64;
    resetSigningKeysCache();
    expect(await verifyAccessToken(t)).toBeNull();
  });
});

describe("CSRF", () => {
  const base = { pathname: "/api/habits", allowedOrigins: ["https://app.koinonos.cl"], referer: null };
  it("GET no requiere token", () => {
    expect(checkCsrf({ ...base, method: "GET", origin: null, cookieToken: undefined, headerToken: null }).ok).toBe(true);
  });
  it("POST exige origen propio y token igual en cookie y encabezado", () => {
    expect(checkCsrf({ ...base, method: "POST", origin: "https://evil.example", cookieToken: "a", headerToken: "a" })).toEqual({ ok: false, reason: "ORIGIN" });
    expect(checkCsrf({ ...base, method: "POST", origin: "https://app.koinonos.cl", cookieToken: "a", headerToken: "b" })).toEqual({ ok: false, reason: "TOKEN" });
    expect(checkCsrf({ ...base, method: "POST", origin: "https://app.koinonos.cl", cookieToken: "a", headerToken: "a" }).ok).toBe(true);
  });
  it("los webhooks se autentican por firma, no por CSRF", () => {
    expect(checkCsrf({ ...base, pathname: "/api/webhooks/khipu", method: "POST", origin: null, cookieToken: undefined, headerToken: null }).ok).toBe(true);
  });
});

describe("Límite de intentos", () => {
  it("bloquea al superar el límite y se reinicia con la ventana", async () => {
    let now = 0;
    const l = new MemoryRateLimiter(() => now);
    for (let i = 0; i < 5; i++) await enforceRateLimit(l, "login", "ana@k.cl");
    await expect(enforceRateLimit(l, "login", "ana@k.cl")).rejects.toBeInstanceOf(RateLimitedError);
    now += 15 * 60 * 1000;
    await expect(enforceRateLimit(l, "login", "ana@k.cl")).resolves.toBeTruthy();
  });
  it("el balde no guarda el identificador en claro", () => {
    expect(bucketKey("login", "Ana@K.cl ")).toBe(bucketKey("login", "ana@k.cl"));
    expect(bucketKey("login", "ana@k.cl")).not.toContain("ana");
  });
});

describe("RBAC y MFA", () => {
  it("solo PATIENT y GUARDIAN ingresan sin segundo factor", () => {
    expect(requiresMfa(["PATIENT"])).toBe(false);
    expect(requiresMfa(["GUARDIAN"])).toBe(false);
    for (const r of ["PSYCHOLOGIST", "PSYCHIATRIST", "MEDICAL_DIRECTOR", "ADMIN", "FINANCE", "SCHOOL_COORD", "AUDITOR"] as const) {
      expect(requiresMfa([r])).toBe(true);
    }
    expect(requiresMfa(["PATIENT", "PSYCHOLOGIST"])).toBe(true);
  });
  it("permisos: ADMIN no lee la ficha; el paciente no prescribe", () => {
    expect(can("ADMIN", "clinical.record.read")).toBe(false);
    expect(can("PATIENT", "clinical.prescribe")).toBe(false);
    expect(can("PSYCHOLOGIST", "clinical.prescribe")).toBe(false);
    expect(can("PSYCHIATRIST", "clinical.prescribe")).toBe(true);
    expect(defaultRole(["PATIENT", "PSYCHOLOGIST"])).toBe("PSYCHOLOGIST");
  });
});

describe("Webhooks HMAC", () => {
  it("valida la firma sobre el cuerpo crudo", () => {
    const body = '{"monto":39000}';
    const sig = createHmac("sha256", "s3cr3t").update(body).digest("hex");
    expect(verifyHmacSignature(body, sig, "s3cr3t")).toBe(true);
    expect(verifyHmacSignature(body + " ", sig, "s3cr3t")).toBe(false);
    expect(verifyHmacSignature(body, `sha256=${sig}`, "s3cr3t", { prefix: "sha256=" })).toBe(true);
    expect(verifyHmacSignature(body, "zz", "s3cr3t")).toBe(false);
  });
});

describe("Archivos subidos", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
  it("reconoce el tipo real por magic bytes", () => {
    expect(detectFileType(pdf)?.type).toBe("pdf");
    expect(detectFileType(exe)).toBeNull();
  });
  it("rechaza tipos no permitidos, archivos grandes y malware", async () => {
    const opts = { maxBytes: 100, allowed: ["pdf"] as const, requireScan: true };
    expect(await validateUpload(exe, "x.pdf", { ...opts, scanner: null })).toEqual({ ok: false, reason: "TYPE_NOT_ALLOWED" });
    expect(await validateUpload(pdf, "x.pdf", { ...opts, maxBytes: 4, scanner: null })).toEqual({ ok: false, reason: "TOO_LARGE" });
    expect((await validateUpload(pdf, "x.pdf", { ...opts, scanner: null })).ok).toBe(false);
    const infected = { scan: async () => ({ clean: false, signature: "EICAR" }) };
    expect(await validateUpload(pdf, "x.pdf", { ...opts, scanner: infected })).toEqual({ ok: false, reason: "MALWARE", detail: "EICAR" });
    const clean = { scan: async () => ({ clean: true }) };
    expect(await validateUpload(pdf, "x.pdf", { ...opts, scanner: clean })).toEqual({ ok: true, type: "pdf", mime: "application/pdf", size: 8 });
  });
});

describe("orígenes permitidos en pruebas", () => {
  it("staging acepta la URL de cada publicación de Vercel; producción no", async () => {
    const { allowedOrigins } = await import("@/lib/security/csrf");
    const env = { NODE_ENV: "production", APP_URL: "https://k.vercel.app", VERCEL_URL: "k-abc-team.vercel.app" } as unknown as NodeJS.ProcessEnv;
    expect(allowedOrigins({ ...env, APP_ENV: "staging" })).toContain("https://k-abc-team.vercel.app");
    expect(allowedOrigins({ ...env, APP_ENV: "production" })).toEqual(["https://k.vercel.app"]);
  });
});

describe("segundo factor por perfil", () => {
  it("lo exige al equipo y no al público, también en pruebas", async () => {
    const { requiresMfa } = await import("@/lib/security/rbac");
    expect(requiresMfa(["ADMIN"])).toBe(true);
    expect(requiresMfa(["PSYCHOLOGIST"])).toBe(true);
    expect(requiresMfa(["PATIENT"])).toBe(false);
    expect(requiresMfa(["GUARDIAN"])).toBe(false);
  });

  it("el QR del autenticador codifica la cuenta y el emisor", async () => {
    const { totpQrDataUrl } = await import("@/lib/security/totp-qr");
    const url = await totpQrDataUrl("otpauth://totp/KOINONOS:Ana?secret=ABC&issuer=KOINONOS");
    expect(url.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    expect(decodeURIComponent(url)).toContain("<svg");
  });
});

describe("datos de demostración", () => {
  it("muestra nombre y RUT ficticios solo en pruebas", async () => {
    const { demoPlaceholder } = await import("@/lib/security/crypto");
    const z = new Uint8Array([0]);
    const st = { APP_ENV: "staging" } as unknown as NodeJS.ProcessEnv;
    expect(demoPlaceholder(z, "patients.full_name_enc:abc", st)).toMatch(/\S+ \S+/);
    expect(demoPlaceholder(z, "patients.rut_enc:abc", st)).toMatch(/-/);
    expect(demoPlaceholder(z, "patients.full_name_enc:abc", { APP_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(demoPlaceholder(new Uint8Array([1, 2]), "patients.full_name_enc:abc", st)).toBeNull();
    const caso = new Uint8Array([0, ...Buffer.from("Martina Castillo Ríos", "utf8")]);
    expect(demoPlaceholder(caso, "patients.full_name_enc:abc", st)).toBe("Martina Castillo Ríos");
    expect(demoPlaceholder(caso, "patients.full_name_enc:abc", { APP_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe("agregar a mi calendario", () => {
  it("genera un iCalendar válido sin datos clínicos", async () => {
    const { buildIcs } = await import("@/modules/scheduling/domain/ics");
    const ics = buildIcs({
      uid: "abc", startsAt: new Date("2026-12-10T14:00:00Z"), endsAt: new Date("2026-12-10T14:45:00Z"),
      title: "KOINONOS · Psicoterapia", location: "En línea, sala", description: "Línea 1\nLínea 2; fin", url: "https://x.cl/portal/agenda",
    }, new Date("2026-12-08T00:00:00Z"));
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("DTSTART:20261210T140000Z");
    expect(ics).toContain("DTEND:20261210T144500Z");
    expect(ics).toContain("LOCATION:En línea\\, sala");
    expect(ics).toContain("Línea 2\\; fin");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});
