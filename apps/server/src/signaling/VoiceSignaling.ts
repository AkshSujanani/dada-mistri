import type { RoomConfig, RoomPhase, SeatRole, ServerToClientEvent } from '@dada-mistri/shared';

export interface VoicePeer {
  role: SeatRole;
  connected: boolean;
}

/**
 * Anti-ghosting: during a match survivors and spectators are two separate voice groups. Lobby and
 * eliminated spectators share one. Survivors also need the room's proximity voice toggle.
 */
export function canSignal(
  from: VoicePeer, to: VoicePeer, phase: RoomPhase, config: Pick<RoomConfig, 'proximityVoiceEnabled'>,
): boolean {
  if (!from.connected || !to.connected) return false;
  const players = [from, to].filter(({ role }) => role === 'player').length;
  if (players === 2) return config.proximityVoiceEnabled;
  return players === 0 || phase !== 'in_match';
}

/** Passes WebRTC offers, answers and ICE candidates between peers. The audio never comes here. */
export class VoiceSignaling {
  constructor(private readonly room: {
    peer(id: string): VoicePeer | undefined;
    phase: RoomPhase;
    config: RoomConfig;
    sendTo(id: string, event: ServerToClientEvent): void;
  }) {}

  /** Returns false when the signal was not delivered. */
  relay(fromPeerId: string, targetPeerId: string, signal: unknown): boolean {
    const from = this.room.peer(fromPeerId);
    const to = this.room.peer(targetPeerId);
    if (!from || !to || fromPeerId === targetPeerId) return false;
    if (!canSignal(from, to, this.room.phase, this.room.config)) return false;
    this.room.sendTo(targetPeerId, { type: 'rtc_signal', fromPeerId, signal });
    return true;
  }
}
