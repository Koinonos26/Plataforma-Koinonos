/**
 * Verificación HMAC de webhooks (Webpay, Khipu, proveedor DTE, WhatsApp).
 * Se valida sobre el cuerpo CRUDO, antes de parsear JSON.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyHmacSignature(
  rawBody: string | Buffer,
  signature: string,
  secret: string,
  opts: { algorithm?: "sha256" | "sha1"; encoding?: "hex" | "base64"; prefix?: string } = {},
): boolean {
  const algorithm = opts.algorithm ?? "sha256";
  const encoding = opts.encoding ?? "hex";
  const sig = opts.prefix && signature.startsWith(opts.prefix) ? signature.slice(opts.prefix.length) : signature;
  const expected = createHmac(algorithm, secret).update(rawBody).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, encoding);
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
