/**
 * Adaptador LiveKit (SFU WebRTC, autoalojable en Chile o en la nube del proveedor).
 * El servidor solo emite tokens de acceso con permisos acotados; los medios
 * viajan cifrados de extremo a extremo con la llave por sala que entrega
 * video-service (el SFU no puede descifrarlos). Sin grabación: el token no
 * concede roomRecord y no se inicia ningún Egress.
 */
import { AccessToken } from "livekit-server-sdk";
import type { JoinCredentials, JoinGrant, VideoProvider } from "../domain/provider";
import { VideoNotConfiguredError } from "../domain/provider";

export class LiveKitProvider implements VideoProvider {
  readonly name = "livekit";
  constructor(
    private readonly url = process.env.LIVEKIT_URL,
    private readonly apiKey = process.env.LIVEKIT_API_KEY,
    private readonly apiSecret = process.env.LIVEKIT_API_SECRET,
  ) {}

  isConfigured(): boolean {
    return !!(this.url && this.apiKey && this.apiSecret);
  }

  async issueJoin(g: JoinGrant): Promise<JoinCredentials> {
    if (!this.isConfigured()) throw new VideoNotConfiguredError();
    const at = new AccessToken(this.apiKey, this.apiSecret, {
      identity: g.identity,
      name: g.displayName,
      ttl: g.ttlSeconds,
      metadata: g.metadata ? JSON.stringify(g.metadata) : undefined,
    });
    at.addGrant({
      room: g.room,
      roomJoin: true,
      canPublish: g.canPublish,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: false,
      roomRecord: false,
    });
    return { provider: this.name, serverUrl: this.url!, token: await at.toJwt() };
  }
}

let provider: import("../domain/provider").VideoProvider | null = null;
export function videoProvider() {
  provider ??= new LiveKitProvider();
  return provider;
}
export function setVideoProvider(p: import("../domain/provider").VideoProvider | null) {
  provider = p;
}
