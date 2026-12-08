/**
 * Puerto de videoconsulta. La aplicación no conoce al proveedor: cualquier
 * SFU WebRTC (LiveKit, Daily, Twilio) que entregue un token por sala sirve.
 *
 * Cifrado de extremo a extremo: además del DTLS-SRTP de WebRTC, el navegador
 * cifra cada cuadro con una llave por sala (Insertable Streams). La llave se
 * entrega solo a los participantes autorizados y el proveedor nunca la ve.
 */
export interface JoinGrant {
  room: string;
  identity: string;
  displayName: string;
  canPublish: boolean;
  /** Metadatos visibles para la contraparte (por ejemplo, RNPI del profesional). */
  metadata?: Record<string, string>;
  ttlSeconds: number;
}

export interface JoinCredentials {
  provider: string;
  serverUrl: string;
  token: string;
}

export interface VideoProvider {
  readonly name: string;
  isConfigured(): boolean;
  issueJoin(grant: JoinGrant): Promise<JoinCredentials>;
}

export class VideoNotConfiguredError extends Error {
  constructor() {
    super("VIDEO_NOT_CONFIGURED");
  }
}
