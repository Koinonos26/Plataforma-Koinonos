"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ExternalE2EEKeyProvider, isE2EESupported, Room, RoomEvent, Track,
  type Participant, type RemoteTrack, type RemoteTrackPublication,
} from "livekit-client";
import { api, messageFor } from "@/shared/lib/api";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Input, Select } from "@/shared/ui/form";
import { AudioFallbackMonitor, type QualitySample } from "../domain/quality";
import { deriveChatKey, openChat, sealChat, type ChatMessage } from "./chat-crypto";
import { Preflight, type PreflightOutcome } from "./preflight";

interface Ticket {
  credentials: { provider: string; serverUrl: string; token: string };
  e2eeKey: string;
  room: string;
  role: "PRACTITIONER" | "PATIENT";
  appointmentId: string | null;
  smaSessionId: string | null;
  startsAt: string;
  endsAt: string;
  practitioner: { name: string; profession: string; rnpi: string | null };
  telemetryEverySeconds: number;
}

interface Peer {
  identity: string;
  name: string;
  role: string;
  appointmentId: string | null;
  video: RemoteTrack | null;
  audio: RemoteTrack | null;
  speaking: boolean;
}

function meta(p: Participant): Record<string, string> {
  try {
    return p.metadata ? (JSON.parse(p.metadata) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function TrackView({ track, kind, label, mirrored }: { track: Track | null; kind: "video" | "audio"; label: string; mirrored?: boolean }) {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!track || !el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  if (kind === "audio") return <audio ref={ref} autoPlay aria-hidden="true" />;
  return (
    <video ref={ref} autoPlay playsInline muted aria-label={label}
      className={`h-full w-full rounded-[0.625rem] bg-koinonos-primary object-cover ${mirrored ? "-scale-x-100" : ""}`} />
  );
}

/** Estadísticas WebRTC estándar: bitrate de bajada, pérdida y latencia. */
async function sample(room: Room, prev: { bytes: number; at: number } | null) {
  let bytes = 0, lost = 0, received = 0, rtt: number | null = null;
  for (const p of room.remoteParticipants.values()) {
    for (const pub of p.trackPublications.values()) {
      const t = pub.track as RemoteTrack | undefined;
      const report = await t?.getRTCStatsReport?.();
      report?.forEach((s: Record<string, unknown>) => {
        if (s.type === "inbound-rtp") {
          bytes += Number(s.bytesReceived ?? 0);
          lost += Math.max(0, Number(s.packetsLost ?? 0));
          received += Number(s.packetsReceived ?? 0);
        }
        if (s.type === "candidate-pair" && s.state === "succeeded" && typeof s.currentRoundTripTime === "number") {
          rtt = Math.round((s.currentRoundTripTime as number) * 1000);
        }
      });
    }
  }
  const now = performance.now();
  const bitrateKbps = prev && now > prev.at && bytes >= prev.bytes ? Math.round(((bytes - prev.bytes) * 8) / (now - prev.at)) : null;
  const packetLossPct = received + lost > 0 ? Math.round((lost / (received + lost)) * 10000) / 100 : null;
  return { q: { bitrateKbps, packetLossPct, rttMs: rtt } as QualitySample, mark: { bytes, at: now } };
}

/**
 * Sala de videoconsulta: E2EE obligatorio, sin grabación, respaldo
 * automático a solo audio y chat privado cifrado. `aside` permite agregar el
 * panel lateral de la SMA.
 */
export function VideoRoom({ joinPath, exitHref, title, aside }: { joinPath: string; exitHref: string; title: string; aside?: ReactNode }) {
  const [phase, setPhase] = useState<"preflight" | "joining" | "in" | "left">("preflight");
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [audioOnly, setAudioOnly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [localVideo, setLocalVideo] = useState<Track | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatPick, setChatTo] = useState("");
  const [chatText, setChatText] = useState("");
  const roomRef = useRef<Room | null>(null);
  const chatKeyRef = useRef<CryptoKey | null>(null);
  const monitorRef = useRef(new AudioFallbackMonitor());
  const audioOnlyRef = useRef(false);

  const refreshPeers = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    setPeers([...room.remoteParticipants.values()].map((p) => {
      const m = meta(p);
      let video: RemoteTrack | null = null, audio: RemoteTrack | null = null;
      for (const pub of p.trackPublications.values()) {
        if (!pub.track || pub.isMuted) continue;
        if (pub.kind === Track.Kind.Video) video = pub.track as RemoteTrack;
        if (pub.kind === Track.Kind.Audio) audio = pub.track as RemoteTrack;
      }
      return { identity: p.identity, name: p.name || "Participante", role: m.role ?? "", appointmentId: m.appointmentId || null, video, audio, speaking: p.isSpeaking };
    }));
  }, []);

  const goAudioOnly = useCallback(async (reason: string) => {
    const room = roomRef.current;
    if (!room) return;
    audioOnlyRef.current = true;
    setAudioOnly(true);
    setNotice(reason);
    await room.localParticipant.setCameraEnabled(false);
    setCamOn(false);
    setLocalVideo(null);
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) if (pub.kind === Track.Kind.Video) (pub as RemoteTrackPublication).setEnabled(false);
    }
    refreshPeers();
  }, [refreshPeers]);

  async function backToVideo() {
    const room = roomRef.current;
    if (!room) return;
    audioOnlyRef.current = false;
    monitorRef.current.reset();
    setAudioOnly(false);
    setNotice(null);
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) if (pub.kind === Track.Kind.Video) (pub as RemoteTrackPublication).setEnabled(true);
    }
    await toggleCam(true);
    refreshPeers();
  }

  async function toggleCam(on: boolean) {
    const room = roomRef.current;
    if (!room) return;
    const pub = await room.localParticipant.setCameraEnabled(on);
    setCamOn(on);
    setLocalVideo(on ? (pub?.track ?? null) : null);
  }

  async function join(o: PreflightOutcome) {
    setPhase("joining");
    setError(null);
    if (!isE2EESupported()) {
      setError("Tu navegador no permite el cifrado de extremo a extremo. Usa Chrome, Edge, Firefox o Safari en su versión actual.");
      setPhase("preflight");
      return;
    }
    try {
      const t = await api<Ticket>(joinPath, { body: {} });
      setTicket(t);
      chatKeyRef.current = await deriveChatKey(t.e2eeKey);
      const keyProvider = new ExternalE2EEKeyProvider();
      const worker = new Worker(new URL("livekit-client/e2ee-worker", import.meta.url));
      const room = new Room({ adaptiveStream: true, dynacast: true, e2ee: { keyProvider, worker } });
      roomRef.current = room;
      await keyProvider.setKey(t.e2eeKey);
      await room.setE2EEEnabled(true);

      room
        .on(RoomEvent.ParticipantConnected, refreshPeers)
        .on(RoomEvent.ParticipantDisconnected, refreshPeers)
        .on(RoomEvent.TrackSubscribed, (_track, pub) => {
          if (audioOnlyRef.current && pub.kind === Track.Kind.Video) pub.setEnabled(false);
          refreshPeers();
        })
        .on(RoomEvent.TrackUnsubscribed, refreshPeers)
        .on(RoomEvent.TrackMuted, refreshPeers)
        .on(RoomEvent.TrackUnmuted, refreshPeers)
        .on(RoomEvent.ActiveSpeakersChanged, refreshPeers)
        .on(RoomEvent.Disconnected, () => setPhase("left"))
        .on(RoomEvent.DataReceived, async (payload, participant, _kind, topic) => {
          if (topic !== "chat" || !chatKeyRef.current || !participant) return;
          const m = await openChat(chatKeyRef.current, payload);
          if (m) setChat((c) => [...c.slice(-99), { ...m, from: participant.identity }]);
        });

      await room.connect(t.credentials.serverUrl, t.credentials.token);
      await room.localParticipant.setMicrophoneEnabled(true);
      if (o.report.verdict === "VIDEO") await toggleCam(true);
      else await goAudioOnly("Entraste solo con audio según la prueba de conexión.");
      refreshPeers();
      setPhase("in");
    } catch (e) {
      roomRef.current?.disconnect();
      roomRef.current = null;
      setError(e instanceof Error && !("status" in e) ? "No pudimos conectar la sala. Revisa tu conexión e inténtalo otra vez." : messageFor(e));
      setPhase("preflight");
    }
  }

  // Muestreo de calidad y telemetría.
  useEffect(() => {
    if (phase !== "in" || !ticket) return;
    let mark: { bytes: number; at: number } | null = null;
    let n = 0;
    const timer = setInterval(async () => {
      const room = roomRef.current;
      if (!room) return;
      const s = await sample(room, mark);
      mark = s.mark;
      if (monitorRef.current.push(s.q)) await goAudioOnly("La conexión está inestable: cambiamos a solo audio para que no se corte.");
      n += 1;
      if (ticket.appointmentId && n % 3 === 0) {
        void api(`/api/video/citas/${ticket.appointmentId}/telemetria`, {
          body: { bitrateKbps: s.q.bitrateKbps, packetLossPct: s.q.packetLossPct, rttMs: s.q.rttMs, audioOnly: audioOnlyRef.current },
        }).catch(() => undefined);
      }
    }, ticket.telemetryEverySeconds * 1000);
    return () => clearInterval(timer);
  }, [phase, ticket, goAudioOnly]);

  useEffect(() => () => void roomRef.current?.disconnect(), []);

  const chatTargets = useMemo(() => {
    if (!ticket) return [];
    if (ticket.role === "PATIENT") return peers.filter((p) => p.role === "PRACTITIONER");
    return peers;
  }, [peers, ticket]);
  // Si quien estaba elegido salió de la sala, el chat apunta al primer participante disponible.
  const chatTo = chatTargets.some((t) => t.identity === chatPick) ? chatPick : (chatTargets[0]?.identity ?? "");

  async function sendChat(e: React.FormEvent) {
    e.preventDefault();
    const room = roomRef.current;
    const key = chatKeyRef.current;
    if (!room || !key || !chatTo || !chatText.trim()) return;
    const m: ChatMessage = { from: room.localParticipant.identity, to: chatTo, text: chatText.trim().slice(0, 1000), at: Date.now() };
    await room.localParticipant.publishData(await sealChat(key, m), { reliable: true, topic: "chat", destinationIdentities: [chatTo] });
    setChat((c) => [...c.slice(-99), m]);
    setChatText("");
  }

  function leave() {
    void roomRef.current?.disconnect();
    setPhase("left");
  }

  if (phase === "left") {
    return (
      <div className="mx-auto max-w-xl space-y-4 text-center">
        <h1 className="font-display text-2xl font-bold">Saliste de la sala</h1>
        <p>La sesión no fue grabada. Si se cortó, puedes volver a entrar mientras la sala siga abierta.</p>
        <div className="flex justify-center gap-2">
          <Button onClick={() => setPhase("preflight")}>Volver a entrar</Button>
          <Link className="k-btn k-btn-ghost" href={exitHref as "/portal"}>Salir</Link>
        </div>
      </div>
    );
  }

  if (phase !== "in") {
    const pre = (
      <div className="mx-auto max-w-3xl space-y-4">
        <h1 className="font-display text-2xl font-bold">{title}</h1>
        {error && <Alert tone="danger" live="assertive">{error}</Alert>}
        {phase === "joining" ? <p role="status">Conectando con cifrado de extremo a extremo…</p> : <Preflight onReady={join} />}
      </div>
    );
    return aside ? <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">{pre}{aside}</div> : pre;
  }

  const nameOf = (identity: string) => (identity === roomRef.current?.localParticipant.identity ? "Tú" : peers.find((p) => p.identity === identity)?.name ?? "Participante");
  const endsIn = ticket ? Math.round((Date.parse(ticket.endsAt) - Date.now()) / 60_000) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[0.625rem] border border-koinonos-border bg-white p-3">
        <div>
          <p className="font-semibold">{ticket?.practitioner.name} · {ticket?.practitioner.profession}</p>
          <p className="text-sm">
            RNPI {ticket?.practitioner.rnpi ?? "en verificación"} · Superintendencia de Salud · Cifrado de extremo a extremo · Sin grabación
          </p>
        </div>
        <p className="text-sm" aria-live="polite">{endsIn > 0 ? `Termina en ${endsIn} min` : "Tiempo cumplido"}</p>
      </div>
      {notice && (
        <Alert tone="warning" title={notice}>
          {audioOnly && <Button size="sm" variant="ghost" className="mt-2" onClick={backToVideo}>Intentar volver al video</Button>}
        </Alert>
      )}
      <div className={aside ? "grid gap-4 lg:grid-cols-[2fr_1fr]" : ""}>
        <div className="space-y-4">
          <div className={`grid gap-3 ${peers.length > 1 ? "sm:grid-cols-2 lg:grid-cols-3" : ""}`}>
            {peers.length === 0 && <p className="rounded-[0.625rem] bg-koinonos-bg p-6 text-center">Esperando a la otra persona…</p>}
            {peers.map((p) => (
              <figure key={p.identity} className={`relative aspect-video overflow-hidden rounded-[0.625rem] bg-koinonos-primary ${p.speaking ? "ring-4 ring-koinonos-accent" : ""}`}>
                {p.video ? <TrackView track={p.video} kind="video" label={`Video de ${p.name}`} /> : (
                  <div className="flex h-full items-center justify-center text-white"><span className="font-display text-2xl">{p.name}</span></div>
                )}
                {p.audio && <TrackView track={p.audio} kind="audio" label="" />}
                <figcaption className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 text-sm text-white">
                  {p.name}{p.role === "PRACTITIONER" ? " (profesional)" : ""}{!p.audio ? " · micrófono apagado" : ""}
                </figcaption>
              </figure>
            ))}
          </div>
          {localVideo && (
            <div className="w-40 sm:w-56"><TrackView track={localVideo} kind="video" label="Tu cámara" mirrored /></div>
          )}
          <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Controles de la llamada">
            <Button variant={micOn ? "ghost" : "danger"} aria-pressed={!micOn}
              onClick={async () => { await roomRef.current?.localParticipant.setMicrophoneEnabled(!micOn); setMicOn(!micOn); }}>
              {micOn ? "Silenciar micrófono" : "Activar micrófono"}
            </Button>
            <Button variant="ghost" aria-pressed={!camOn} disabled={audioOnly} onClick={() => toggleCam(!camOn)}>
              {camOn ? "Apagar cámara" : "Encender cámara"}
            </Button>
            {!audioOnly && <Button variant="ghost" onClick={() => goAudioOnly("Cambiaste a solo audio.")}>Solo audio</Button>}
            <Button variant="danger" onClick={leave}>Salir de la sala</Button>
          </div>

          <section aria-labelledby="chat-title" className="rounded-[0.625rem] border border-koinonos-border bg-white p-3">
            <h2 id="chat-title" className="font-semibold">Chat privado (cifrado)</h2>
            <ol className="mt-2 max-h-48 space-y-1 overflow-auto" aria-live="polite">
              {chat.map((m, i) => (
                <li key={i} className="text-sm"><span className="font-semibold">{nameOf(m.from)}{ticket?.role === "PRACTITIONER" && m.to !== roomRef.current?.localParticipant.identity ? ` → ${nameOf(m.to)}` : ""}:</span> {m.text}</li>
              ))}
            </ol>
            <form onSubmit={sendChat} className="mt-2 flex flex-wrap gap-2">
              {chatTargets.length > 1 && (
                <Select aria-label="Destinatario" className="w-auto" value={chatTo} onChange={(e) => setChatTo(e.target.value)}>
                  {chatTargets.map((t) => <option key={t.identity} value={t.identity}>{t.name}</option>)}
                </Select>
              )}
              <Input aria-label="Mensaje" className="min-w-0 flex-1" maxLength={1000} value={chatText} onChange={(e) => setChatText(e.target.value)} placeholder="Escribe un mensaje" />
              <Button type="submit" size="sm" disabled={!chatTo || !chatText.trim()}>Enviar</Button>
            </form>
          </section>
        </div>
        {aside}
      </div>
    </div>
  );
}
