/**
 * Cifrado del chat privado de la sala (AES-256-GCM con WebCrypto).
 *
 * La llave se deriva con HKDF de la llave E2EE de la sala, con un contexto
 * propio ("koinonos-chat"), de modo que nunca se reutiliza la misma llave
 * para medios y para texto. El SFU solo transporta bytes cifrados.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

export async function deriveChatKey(roomKeyB64: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(roomKeyB64), (c) => c.charCodeAt(0));
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("koinonos-chat") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export interface ChatMessage {
  from: string;
  to: string;
  text: string;
  at: number;
}

/** [12 bytes IV][texto cifrado]. */
export async function sealChat(key: CryptoKey, m: ChatMessage): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(m))));
  const out = new Uint8Array(new ArrayBuffer(12 + ct.length));
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

export async function openChat(key: CryptoKey, payload: Uint8Array): Promise<ChatMessage | null> {
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: payload.slice(0, 12) }, key, payload.slice(12));
    const m = JSON.parse(dec.decode(pt)) as ChatMessage;
    return typeof m.text === "string" && m.text.length <= 1000 ? m : null;
  } catch {
    return null;
  }
}
