import { describe, expect, it } from 'vitest';
import type { RoomConfig, RoomPhase, SeatRole, ServerToClientEvent } from '@dada-mistri/shared';
import { DEFAULT_CONFIG } from '../src/rooms/GameRoom.js';
import { VoiceSignaling } from '../src/signaling/VoiceSignaling.js';

function makeRoom(phase: RoomPhase, config: Partial<RoomConfig> = {}) {
  const roles: Record<string, SeatRole> = {
    player1: 'player', player2: 'player', guest1: 'spectator_lobby', guest2: 'spectator_lobby', ghost: 'eliminated_spectator',
  };
  const received: Array<[string, ServerToClientEvent]> = [];
  const voice = new VoiceSignaling({
    phase, config: { ...DEFAULT_CONFIG, proximityVoiceEnabled: true, ...config },
    peer: (id) => (roles[id] ? { role: roles[id], connected: id !== 'guest2' } : undefined),
    sendTo: (id, event) => received.push([id, event]),
  });
  return { received, relay: (from: string, to: string) => voice.relay(from, to, { sdp: 'offer' }) };
}

describe('VoiceSignaling', () => {
  it('connects players to players with the sender filled in by the server', () => {
    const { relay, received } = makeRoom('in_match');
    expect(relay('player1', 'player2')).toBe(true);
    expect(received).toEqual([['player2', { type: 'rtc_signal', fromPeerId: 'player1', signal: { sdp: 'offer' } }]]);
  });

  it('isolates spectators from players during a match, in both directions', () => {
    const { relay, received } = makeRoom('in_match');
    for (const spectator of ['guest1', 'ghost']) {
      expect(relay(spectator, 'player1')).toBe(false);
      expect(relay('player1', spectator)).toBe(false);
    }
    expect(received).toEqual([]);
    expect(relay('guest1', 'ghost')).toBe(true); // Their own channel stays open.
  });

  it('lets everybody talk before and after the match', () => {
    for (const phase of ['lobby', 'ended'] as const) expect(makeRoom(phase).relay('guest1', 'player1')).toBe(true);
  });

  it('respects the voice toggle, and never delivers to strangers, oneself or lost peers', () => {
    expect(makeRoom('in_match', { proximityVoiceEnabled: false }).relay('player1', 'player2')).toBe(false);
    const { relay, received } = makeRoom('lobby');
    expect([relay('player1', 'nobody'), relay('nobody', 'player1'), relay('player1', 'player1'), relay('guest1', 'guest2')])
      .toEqual([false, false, false, false]);
    expect(received).toEqual([]);
  });
});
