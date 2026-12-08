/**
 * Validación de archivos subidos (pruebas psicométricas, informes, imágenes).
 *
 * 1. Tamaño máximo.
 * 2. Tipo real por "magic bytes": no se confía en la extensión ni en el
 *    Content-Type que manda el navegador.
 * 3. Escaneo antimalware por HTTP (ClamAV REST u otro) en MALWARE_SCAN_URL.
 *    Si no está configurado en producción, se rechaza la carga.
 */
export type AllowedFileType = "pdf" | "png" | "jpeg" | "webp";

const signatures: { type: AllowedFileType; mime: string; test: (b: Uint8Array) => boolean }[] = [
  { type: "pdf", mime: "application/pdf", test: (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  { type: "png", mime: "image/png", test: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: "jpeg", mime: "image/jpeg", test: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  {
    type: "webp",
    mime: "image/webp",
    test: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b.subarray(8), [0x57, 0x45, 0x42, 0x50]),
  },
];

function startsWith(b: Uint8Array, sig: number[]): boolean {
  return b.length >= sig.length && sig.every((v, i) => b[i] === v);
}

export function detectFileType(bytes: Uint8Array): { type: AllowedFileType; mime: string } | null {
  const hit = signatures.find((s) => s.test(bytes));
  return hit ? { type: hit.type, mime: hit.mime } : null;
}

export interface MalwareScanner {
  /** true si el archivo está limpio. */
  scan(bytes: Uint8Array, filename: string): Promise<{ clean: boolean; signature?: string }>;
}

/**
 * Escáner por HTTP. Espera un servicio que reciba multipart "file" y responda
 * JSON { clean: boolean, signature?: string } (adaptable a ClamAV REST).
 */
export class HttpMalwareScanner implements MalwareScanner {
  constructor(private readonly url: string, private readonly timeoutMs = 20_000) {}

  async scan(bytes: Uint8Array, filename: string) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), filename);
    const res = await fetch(this.url, { method: "POST", body: form, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`Escáner antimalware respondió ${res.status}`);
    const body = (await res.json()) as { clean?: unknown; signature?: unknown };
    return {
      clean: body.clean === true,
      signature: typeof body.signature === "string" ? body.signature : undefined,
    };
  }
}

export type UploadVerdict =
  | { ok: true; type: AllowedFileType; mime: string; size: number }
  | { ok: false; reason: "EMPTY" | "TOO_LARGE" | "TYPE_NOT_ALLOWED" | "MALWARE" | "SCANNER_UNAVAILABLE"; detail?: string };

export async function validateUpload(
  bytes: Uint8Array,
  filename: string,
  opts: { maxBytes: number; allowed: readonly AllowedFileType[]; scanner: MalwareScanner | null; requireScan: boolean },
): Promise<UploadVerdict> {
  if (bytes.length === 0) return { ok: false, reason: "EMPTY" };
  if (bytes.length > opts.maxBytes) return { ok: false, reason: "TOO_LARGE" };
  const t = detectFileType(bytes);
  if (!t || !opts.allowed.includes(t.type)) return { ok: false, reason: "TYPE_NOT_ALLOWED" };
  if (!opts.scanner) {
    return opts.requireScan ? { ok: false, reason: "SCANNER_UNAVAILABLE" } : { ok: true, ...t, size: bytes.length };
  }
  try {
    const r = await opts.scanner.scan(bytes, filename);
    if (!r.clean) return { ok: false, reason: "MALWARE", detail: r.signature };
  } catch (e) {
    return { ok: false, reason: "SCANNER_UNAVAILABLE", detail: (e as Error).message };
  }
  return { ok: true, ...t, size: bytes.length };
}

export function defaultScanner(env: NodeJS.ProcessEnv = process.env): MalwareScanner | null {
  return env.MALWARE_SCAN_URL ? new HttpMalwareScanner(env.MALWARE_SCAN_URL) : null;
}
