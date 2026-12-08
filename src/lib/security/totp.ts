/**
 * TOTP (RFC 6238) / HOTP (RFC 4226) con SHA-1, 6 dígitos y paso de 30 s,
 * compatible con Google Authenticator, Microsoft Authenticator y 1Password.
 */
import { createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "./crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, "").replace(/\s/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Secreto base32 inválido");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return code.toString().padStart(digits, "0");
}

export function totpAt(secretB32: string, timeMs: number, stepSeconds = 30, digits = 6): string {
  return hotp(base32Decode(secretB32), Math.floor(timeMs / 1000 / stepSeconds), digits);
}

/**
 * Verifica un código con tolerancia de ±`window` pasos. Devuelve el paso
 * aceptado (para impedir reutilizar el mismo código) o null.
 * `lastUsedStep`: último paso aceptado para este factor; se rechazan pasos ≤.
 */
export function verifyTotp(
  token: string,
  secretB32: string,
  opts: { nowMs?: number; window?: number; lastUsedStep?: number | null } = {},
): number | null {
  if (!/^\d{6}$/.test(token)) return null;
  const now = opts.nowMs ?? Date.now();
  const window = opts.window ?? 1;
  const step = Math.floor(now / 30_000);
  const secret = base32Decode(secretB32);
  for (let d = -window; d <= window; d++) {
    const s = step + d;
    if (opts.lastUsedStep != null && s <= opts.lastUsedStep) continue;
    if (safeEqual(hotp(secret, s), token)) return s;
  }
  return null;
}

export function otpauthUri(secretB32: string, accountName: string, issuer = "KOINONOS"): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
