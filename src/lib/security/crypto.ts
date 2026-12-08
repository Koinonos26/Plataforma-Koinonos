/**
 * Cifrado de columnas sensibles (AES-256-GCM) y hashes de búsqueda.
 *
 * Formato del sobre (bytea en la BD):
 *   [0]      versión del formato (0x01)
 *   [1..2]   versión de la llave de datos (uint16 big-endian)
 *   [3..14]  IV de 12 bytes (aleatorio por mensaje)
 *   [15..30] tag de autenticación GCM (16 bytes)
 *   [31..]   texto cifrado
 *
 * AAD (datos asociados): cada valor se liga a su contexto, por ejemplo
 * "clinical_notes.content_enc:<patientId>". Copiar un texto cifrado a otra
 * fila o columna hace fallar el descifrado.
 *
 * Rotación: se cifra siempre con la versión activa; se descifra con la
 * versión que indica el sobre. Las llaves antiguas se mantienen solo para leer.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const FORMAT = 0x01;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER = 1 + 2 + IV_LEN + TAG_LEN;

export interface KeyProvider {
  /** Versión con la que se cifran los datos nuevos. */
  activeVersion(): number;
  /** Llave de 32 bytes para una versión. */
  getKey(version: number): Promise<Buffer>;
}

/**
 * Llaves locales desde variables de entorno.
 *  - DATA_KEYS_JSON='{"1":"<base64>","2":"<base64>"}' (rotación), o
 *  - LOCAL_DATA_KEY_BASE64='<base64>' (una sola versión, desarrollo).
 * En producción se reemplaza por un proveedor KMS que implemente KeyProvider
 * (las DEK se piden descifradas al KMS y se guardan en memoria).
 */
export class EnvKeyProvider implements KeyProvider {
  private readonly keys = new Map<number, Buffer>();
  private readonly active: number;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    if (env.DATA_KEYS_JSON) {
      const parsed = JSON.parse(env.DATA_KEYS_JSON) as Record<string, string>;
      for (const [v, b64] of Object.entries(parsed)) this.keys.set(Number(v), decodeKey(b64));
    } else if (env.LOCAL_DATA_KEY_BASE64) {
      this.keys.set(Number(env.DATA_KEY_VERSION ?? 1), decodeKey(env.LOCAL_DATA_KEY_BASE64));
    }
    if (this.keys.size === 0) throw new Error("No hay llaves de datos configuradas (DATA_KEYS_JSON o LOCAL_DATA_KEY_BASE64)");
    this.active = Number(env.DATA_KEY_VERSION ?? Math.max(...this.keys.keys()));
    if (!this.keys.has(this.active)) throw new Error(`La versión activa ${this.active} no tiene llave`);
  }

  activeVersion(): number {
    return this.active;
  }

  async getKey(version: number): Promise<Buffer> {
    const k = this.keys.get(version);
    if (!k) throw new Error(`Llave de datos versión ${version} no disponible`);
    return k;
  }
}

function decodeKey(b64: string): Buffer {
  const k = Buffer.from(b64, "base64");
  if (k.length !== 32) throw new Error("Cada llave de datos debe medir 32 bytes (AES-256)");
  return k;
}

export class FieldCipher {
  constructor(private readonly keys: KeyProvider) {}

  async encrypt(plaintext: string | Uint8Array, aad: string): Promise<Uint8Array<ArrayBuffer>> {
    const version = this.keys.activeVersion();
    const key = await this.keys.getKey(version);
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ct = Buffer.concat([cipher.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : Buffer.from(plaintext)), cipher.final()]);
    const header = Buffer.alloc(3);
    header.writeUInt8(FORMAT, 0);
    header.writeUInt16BE(version, 1);
    // Uint8Array sobre ArrayBuffer propio: es el tipo que Prisma espera para Bytes.
    return new Uint8Array(Buffer.concat([header, iv, cipher.getAuthTag(), ct]));
  }

  async decrypt(envelope: Uint8Array, aad: string): Promise<Buffer> {
    const buf = Buffer.from(envelope);
    if (buf.length < HEADER || buf.readUInt8(0) !== FORMAT) throw new Error("Sobre cifrado inválido");
    const version = buf.readUInt16BE(1);
    const key = await this.keys.getKey(version);
    const iv = buf.subarray(3, 3 + IV_LEN);
    const tag = buf.subarray(3 + IV_LEN, HEADER);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(buf.subarray(HEADER)), decipher.final()]);
  }

  async decryptString(envelope: Uint8Array, aad: string): Promise<string> {
    const demo = demoPlaceholder(envelope, aad);
    if (demo !== null) return demo;
    return (await this.decrypt(envelope, aad)).toString("utf8");
  }

  async encryptJson(value: unknown, aad: string): Promise<Uint8Array<ArrayBuffer>> {
    return this.encrypt(JSON.stringify(value), aad);
  }

  async decryptJson<T>(envelope: Uint8Array, aad: string): Promise<T> {
    return JSON.parse(await this.decryptString(envelope, aad)) as T;
  }

  /** Versión de llave con que fue cifrado un sobre (para re-cifrar en la rotación). */
  static keyVersionOf(envelope: Uint8Array): number {
    return Buffer.from(envelope).readUInt16BE(1);
  }
}

/**
 * HMAC-SHA256 con pepper, en hex (64 caracteres, cabe en char(64)).
 * Permite buscar por RUT u otros identificadores sin descifrar.
 * `purpose` separa dominios: el hash de un RUT no sirve para buscar un código OTP.
 */
export function lookupHash(value: string, purpose: string, pepperB64 = process.env.HASH_PEPPER_BASE64): string {
  if (!pepperB64) throw new Error("HASH_PEPPER_BASE64 no definida");
  return createHmac("sha256", Buffer.from(pepperB64, "base64")).update(`${purpose}\u0000${value}`).digest("hex");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Comparación en tiempo constante de dos cadenas hex o texto. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

let defaultCipher: FieldCipher | null = null;

/** Cifrador del proceso, construido perezosamente desde el entorno. */
export function fieldCipher(): FieldCipher {
  defaultCipher ??= new FieldCipher(new EnvKeyProvider());
  return defaultCipher;
}

const DEMO_NAMES = ["Camila Rojas", "Matías González", "Valentina Muñoz", "Benjamín Soto", "Isidora Pérez", "Tomás Contreras", "Florencia Díaz", "Joaquín Silva"];
const DEMO_RUTS = ["11.111.111-1", "12.345.678-5", "15.432.876-2", "17.654.321-K", "18.222.333-4", "19.876.543-2", "20.111.222-0", "21.333.444-5"];

/**
 * Solo en pruebas (APP_ENV=staging): el seed de demostración guarda un byte
 * 0x00 en lugar de nombre y RUT cifrados. Se muestran datos ficticios estables
 * por registro para poder presentar la plataforma. En producción ese byte
 * sigue siendo un sobre inválido y lanza error.
 */
export function demoPlaceholder(envelope: Uint8Array, aad: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.APP_ENV !== "staging" || envelope.length === 0 || envelope[0] !== 0) return null;
  // 0x00 + texto: los casos de práctica (scripts/seed-demo-casos.mjs) guardan su nombre y RUT ficticios.
  if (envelope.length > 1) return Buffer.from(envelope.subarray(1)).toString("utf8");
  const id = aad.slice(aad.indexOf(":") + 1);
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  if (aad.includes("full_name_enc")) return DEMO_NAMES[h % DEMO_NAMES.length]!;
  if (aad.includes("rut_enc")) return DEMO_RUTS[h % DEMO_RUTS.length]!;
  return "";
}
