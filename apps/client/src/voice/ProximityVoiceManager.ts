import type { LobbySeat, RoomConfig, RoomPhase, SeatRole } from '@dada-mistri/shared';
import type { MovingSource } from '../audio/SpatialAudioEngine.js';

/** Quieter than this is a whisper, which the server ignores. */
export const WHISPER_RMS = 0.05;
/** `voice_level` is sent at most ten times per second. */
export const VOICE_LEVEL_INTERVAL_MS = 100;
const RETRY_MS = 3000;

export interface VoicePeer { id: string; role: SeatRole; connected: boolean }

/**
 * Who may talk to whom, mirroring `canSignal` on the server. During a match survivors and spectators
 * are separate groups, so being eliminated ends all connections to survivors (anti-ghosting). With
 * proximity voice switched off only spectators can talk among themselves.
 */
export function canTalk(
  from: VoicePeer, to: VoicePeer, phase: RoomPhase, config: Pick<RoomConfig, 'proximityVoiceEnabled'>,
): boolean {
  if (from.id === to.id || !from.connected || !to.connected) return false;
  const players = [from, to].filter(({ role }) => role === 'player').length;
  if (players === 0) return true;
  if (!config.proximityVoiceEnabled) return false;
  return players === 2 || phase !== 'in_match';
}

export function allowedPeers(
  selfId: string, seats: readonly LobbySeat[], phase: RoomPhase, config: Pick<RoomConfig, 'proximityVoiceEnabled'>,
): string[] {
  const self = seats.find(({ id }) => id === selfId);
  return self ? seats.filter((seat) => canTalk(self, seat, phase, config)).map(({ id }) => id) : [];
}

export function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
}

/** What travels inside `rtc_signal`. It comes from other players, so it is checked before use. */
type VoiceSignal =
  /** Voice was switched on. `reply` asks the other side to answer with its own hello. */
  | { kind: 'hello'; reply: boolean }
  | { kind: 'bye' }
  | { kind: 'offer' | 'answer'; session: string; sdp: string }
  | { kind: 'ice'; session: string; candidate: RTCIceCandidateInit };

export function parseVoiceSignal(value: unknown): VoiceSignal | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  switch (raw.kind) {
    case 'hello':
      return { kind: 'hello', reply: raw.reply === true };
    case 'bye':
      return { kind: 'bye' };
    case 'offer':
    case 'answer':
      return typeof raw.session === 'string' && typeof raw.sdp === 'string'
        ? { kind: raw.kind, session: raw.session, sdp: raw.sdp } : null;
    case 'ice':
      return typeof raw.session === 'string' && typeof raw.candidate === 'object' && raw.candidate !== null
        ? { kind: 'ice', session: raw.session, candidate: raw.candidate as RTCIceCandidateInit } : null;
    default:
      return null;
  }
}

interface Peer {
  session: string;
  connection: RTCPeerConnection;
  /** Candidates that arrived before the remote description. */
  candidates: RTCIceCandidateInit[];
  isDescribed: boolean;
  source: MovingSource | null;
  /** Chrome only feeds a remote stream into Web Audio while a media element plays it. */
  element: HTMLAudioElement | null;
}

export interface VoiceHooks {
  signal(targetPeerId: string, signal: unknown): void;
  voiceLevel(rms: number): void;
  attach(stream: MediaStream): MovingSource | null;
  audioContext(): AudioContext | null;
  onChange?(): void;
}

/** `VITE_ICE_SERVERS` holds a JSON list, for instance with a TURN relay for strict networks. */
function iceServers(): RTCIceServer[] {
  const configured = import.meta.env?.VITE_ICE_SERVERS as string | undefined;
  if (configured) {
    try {
      const parsed: unknown = JSON.parse(configured);
      if (Array.isArray(parsed)) return parsed as RTCIceServer[];
    } catch {
      console.warn('VITE_ICE_SERVERS is not valid JSON. Using the default STUN server.');
    }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }];
}

/**
 * Peer-to-peer voice. Nothing connects until the player switches voice on. In each pair the peer
 * with the smaller id makes the offer, so offers never collide.
 */
export class ProximityVoiceManager {
  isEnabled = false;
  isMuted = false;
  /** Microphone level of the last frame. */
  rms = 0;

  private isStarting = false;
  private selfId = '';
  private allowed = new Set<string>();
  private readonly ready = new Set<string>();
  private readonly peers = new Map<string, Peer>();
  private microphone: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private samples = new Float32Array(0);
  private nextLevelAtMs = 0;
  private nextSession = 1;

  constructor(private readonly hooks: VoiceHooks) {}

  get hasMicrophone(): boolean {
    return this.microphone !== null;
  }

  get connectedCount(): number {
    return [...this.peers.values()].filter(({ connection }) => connection.connectionState === 'connected').length;
  }

  /** Call this from a click. Without a microphone the player can still listen. */
  async enable(): Promise<void> {
    if (this.isEnabled || this.isStarting) return;
    this.isStarting = true;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      // Refused, or there is no microphone.
    }
    if (!this.isStarting) { // Left the room while the browser was asking.
      for (const track of stream?.getTracks() ?? []) track.stop();
      return;
    }
    this.isStarting = false;
    this.isEnabled = true;
    this.isMuted = false;
    this.microphone = stream;
    this.startMetering();
    for (const id of this.allowed) this.send(id, { kind: 'hello', reply: true });
    this.hooks.onChange?.();
  }

  disable(): void {
    this.isStarting = false;
    if (!this.isEnabled) return;
    for (const id of this.allowed) this.send(id, { kind: 'bye' });
    this.isEnabled = false;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    for (const track of this.microphone?.getTracks() ?? []) track.stop();
    this.microphone = null;
    this.analyser?.disconnect();
    this.analyser = null;
    this.rms = 0;
    this.hooks.onChange?.();
  }

  toggleMute(): void {
    this.isMuted = !this.isMuted;
    for (const track of this.microphone?.getAudioTracks() ?? []) track.enabled = !this.isMuted;
    this.hooks.onChange?.();
  }

  /**
   * Call this on every change of seats, phase or config. Connections that are no longer allowed are
   * closed at once: spectators lose the survivors when the match starts, and so do eliminated players.
   */
  sync(selfId: string, seats: readonly LobbySeat[], phase: RoomPhase, config: Pick<RoomConfig, 'proximityVoiceEnabled'>): void {
    this.selfId = selfId;
    const allowed = new Set(allowedPeers(selfId, seats, phase, config));
    for (const id of [...this.peers.keys()]) if (!allowed.has(id)) this.closePeer(id);
    for (const id of [...this.ready]) if (!allowed.has(id)) this.ready.delete(id);
    const added = [...allowed].filter((id) => !this.allowed.has(id));
    this.allowed = allowed;
    if (this.isEnabled) for (const id of added) this.send(id, { kind: 'hello', reply: true });
    this.hooks.onChange?.();
  }

  /** Leaving the room. The microphone stays on for the next one only if voice is enabled again. */
  leave(): void {
    this.disable();
    this.allowed.clear();
    this.ready.clear();
  }

  async onSignal(fromPeerId: string, signal: unknown): Promise<void> {
    const message = parseVoiceSignal(signal);
    if (!message || !this.allowed.has(fromPeerId)) return;
    try {
      await this.handle(fromPeerId, message);
    } catch (error) {
      console.warn('Voice connection failed', error);
      this.closePeer(fromPeerId);
    }
  }

  /** Positions each voice, or plays it from nearby when the speaker has no place in the world. */
  update(nowMs: number, positionOf: (peerId: string) => Parameters<MovingSource['move']> | null): void {
    for (const [id, { source }] of this.peers) {
      const place = positionOf(id);
      if (place) source?.move(...place);
    }
    if (!this.analyser || this.isMuted) {
      this.rms = 0;
      return;
    }
    this.analyser.getFloatTimeDomainData(this.samples);
    this.rms = rmsOf(this.samples);
    if (this.rms < WHISPER_RMS || nowMs < this.nextLevelAtMs) return;
    this.nextLevelAtMs = nowMs + VOICE_LEVEL_INTERVAL_MS;
    this.hooks.voiceLevel(Math.round(this.rms * 1000) / 1000);
  }

  private async handle(id: string, message: VoiceSignal): Promise<void> {
    if (message.kind === 'bye') {
      this.ready.delete(id);
      this.closePeer(id);
      return;
    }
    if (!this.isEnabled) return;
    switch (message.kind) {
      case 'hello':
        this.ready.add(id);
        if (message.reply) this.send(id, { kind: 'hello', reply: false });
        if (this.selfId < id) await this.offer(id);
        return;
      case 'offer': {
        if (this.selfId < id) return; // Only the peer with the smaller id offers.
        const peer = this.openPeer(id, message.session);
        await peer.connection.setRemoteDescription({ type: 'offer', sdp: message.sdp });
        await this.described(peer);
        const transceiver = peer.connection.getTransceivers()[0];
        if (transceiver) {
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(this.microphone?.getAudioTracks()[0] ?? null);
        }
        const answer = await peer.connection.createAnswer();
        await peer.connection.setLocalDescription(answer);
        this.send(id, { kind: 'answer', session: peer.session, sdp: answer.sdp ?? '' });
        return;
      }
      case 'answer': {
        const peer = this.peers.get(id);
        if (peer?.session !== message.session || peer.connection.signalingState !== 'have-local-offer') return;
        await peer.connection.setRemoteDescription({ type: 'answer', sdp: message.sdp });
        await this.described(peer);
        return;
      }
      case 'ice': {
        const peer = this.peers.get(id);
        if (peer?.session !== message.session) return;
        if (peer.isDescribed) await peer.connection.addIceCandidate(message.candidate);
        else if (peer.candidates.length < 64) peer.candidates.push(message.candidate);
      }
    }
  }

  private async described(peer: Peer): Promise<void> {
    peer.isDescribed = true;
    for (const candidate of peer.candidates.splice(0)) await peer.connection.addIceCandidate(candidate);
  }

  private async offer(id: string): Promise<void> {
    const peer = this.openPeer(id, `${this.selfId.slice(0, 8)}-${this.nextSession++}`);
    const transceiver = peer.connection.addTransceiver('audio', { direction: 'sendrecv' });
    await transceiver.sender.replaceTrack(this.microphone?.getAudioTracks()[0] ?? null);
    const offer = await peer.connection.createOffer();
    await peer.connection.setLocalDescription(offer);
    this.send(id, { kind: 'offer', session: peer.session, sdp: offer.sdp ?? '' });
  }

  private openPeer(id: string, session: string): Peer {
    this.closePeer(id);
    const connection = new RTCPeerConnection({ iceServers: iceServers() });
    const peer: Peer = { session, connection, candidates: [], isDescribed: false, source: null, element: null };
    this.peers.set(id, peer);
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && this.peers.get(id) === peer) this.send(id, { kind: 'ice', session, candidate: candidate.toJSON() });
    };
    connection.ontrack = ({ track }) => {
      if (this.peers.get(id) !== peer) return;
      const stream = new MediaStream([track]);
      peer.element = new Audio();
      peer.element.srcObject = stream;
      peer.element.muted = true;
      void peer.element.play().catch(() => {});
      peer.source = this.hooks.attach(stream);
    };
    connection.onconnectionstatechange = () => {
      if (this.peers.get(id) !== peer) return;
      this.hooks.onChange?.();
      if (connection.connectionState !== 'failed') return;
      this.closePeer(id);
      setTimeout(() => {
        const isWanted = this.isEnabled && this.allowed.has(id) && this.ready.has(id) && !this.peers.has(id);
        if (isWanted && this.selfId < id) void this.offer(id).catch(() => this.closePeer(id));
      }, RETRY_MS);
    };
    return peer;
  }

  private closePeer(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.source?.stop();
    if (peer.element) peer.element.srcObject = null;
    peer.connection.close();
    this.hooks.onChange?.();
  }

  private send(id: string, signal: VoiceSignal): void {
    this.hooks.signal(id, signal);
  }

  private startMetering(): void {
    const context = this.hooks.audioContext();
    if (!context || !this.microphone) return;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.samples = new Float32Array(this.analyser.fftSize);
    context.createMediaStreamSource(this.microphone).connect(this.analyser);
  }
}
