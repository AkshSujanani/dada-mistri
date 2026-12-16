import type { LobbySeat, RoomPhase, SeatRole } from '@dada-mistri/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseServerEvent, resolveServerUrl } from '../src/net/NetworkClient.js';
import { ProximityVoiceManager, allowedPeers, parseVoiceSignal, rmsOf } from '../src/voice/ProximityVoiceManager.js';

const seat = (id: string, role: SeatRole = 'player', connected = true): LobbySeat => ({ id, name: id, role, isAdmin: false, connected });
const on = { proximityVoiceEnabled: true };
const off = { proximityVoiceEnabled: false };

describe('who may talk to whom', () => {
  const seats = [seat('a'), seat('b'), seat('gone', 'player', false), seat('dead', 'eliminated_spectator'), seat('watcher', 'spectator_lobby')];

  it('separates survivors from spectators during a match', () => {
    expect(allowedPeers('a', seats, 'in_match', on)).toEqual(['b']);
    expect(allowedPeers('dead', seats, 'in_match', on)).toEqual(['watcher']);
    expect(allowedPeers('a', seats, 'lobby', on)).toEqual(['b', 'dead', 'watcher']);
  });

  it('keeps survivors silent when the admin switched voice off', () => {
    expect(allowedPeers('a', seats, 'in_match', off)).toEqual([]);
    expect(allowedPeers('watcher', seats, 'in_match', off)).toEqual(['dead']);
  });
});

describe('ProximityVoiceManager', () => {
  class FakeConnection {
    static open = new Set<FakeConnection>();
    connectionState = 'new';
    signalingState = 'stable';
    constructor() { FakeConnection.open.add(this); }
    addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async setLocalDescription() {}
    close() { FakeConnection.open.delete(this); }
  }
  let sent: Array<{ to: string; kind: string }>;
  let voice: ProximityVoiceManager;
  const sync = (seats: LobbySeat[], phase: RoomPhase, self = 'a') => voice.sync(self, seats, phase, on);

  beforeEach(() => {
    vi.stubGlobal('RTCPeerConnection', FakeConnection);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => { throw new Error('no microphone'); } } });
    FakeConnection.open.clear();
    sent = [];
    voice = new ProximityVoiceManager({
      signal: (to, signal) => sent.push({ to, kind: (signal as { kind: string }).kind }),
      voiceLevel: () => {}, attach: () => null, audioContext: () => null,
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('connects nobody before voice is switched on', async () => {
    sync([seat('a'), seat('b')], 'lobby');
    await voice.onSignal('b', { kind: 'hello', reply: true });
    expect([sent.length, FakeConnection.open.size]).toEqual([0, 0]);
  });

  it('greets the others, and the smaller id makes the offer', async () => {
    sync([seat('a'), seat('b')], 'lobby');
    await voice.enable();
    await voice.onSignal('b', { kind: 'hello', reply: false });
    expect(sent).toEqual([{ to: 'b', kind: 'hello' }, { to: 'b', kind: 'offer' }]);
    expect(FakeConnection.open.size).toBe(1);
  });

  it('drops spectators when the match starts, and everybody when voice is left', async () => {
    const seats = [seat('a'), seat('b'), seat('c', 'spectator_lobby')];
    sync(seats, 'lobby');
    await voice.enable();
    for (const id of ['b', 'c']) await voice.onSignal(id, { kind: 'hello', reply: false });
    expect(FakeConnection.open.size).toBe(2);
    sync(seats, 'in_match');
    expect(FakeConnection.open.size).toBe(1);
    await voice.onSignal('c', { kind: 'hello', reply: false });
    expect(FakeConnection.open.size).toBe(1);
    voice.leave();
    expect(FakeConnection.open.size).toBe(0);
  });

  it('cuts an eliminated player off from the survivors', async () => {
    sync([seat('a'), seat('b')], 'in_match');
    await voice.enable();
    await voice.onSignal('b', { kind: 'hello', reply: false });
    expect(FakeConnection.open.size).toBe(1);
    sync([seat('a', 'eliminated_spectator'), seat('b')], 'in_match');
    expect(FakeConnection.open.size).toBe(0);
  });
});

it('rejects malformed signals from other players', () => {
  for (const value of [null, 'offer', {}, { kind: 'offer' }, { kind: 'ice', session: 's', candidate: null }, { kind: 'x' }]) {
    expect(parseVoiceSignal(value)).toBeNull();
  }
  expect(parseVoiceSignal({ kind: 'offer', session: 's', sdp: 'v=0', extra: 1 })).toEqual({ kind: 'offer', session: 's', sdp: 'v=0' });
});

it('measures microphone loudness as RMS', () => {
  expect(rmsOf(new Float32Array(0))).toBe(0);
  expect(rmsOf(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
});

it('finds the server next to the page and ignores broken frames', () => {
  expect(resolveServerUrl(undefined, { protocol: 'https:', host: 'castle.example' })).toBe('wss://castle.example/ws');
  expect(resolveServerUrl(undefined, { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
  expect(resolveServerUrl('wss://game.example', { protocol: 'http:', host: 'x' })).toBe('wss://game.example');
  expect(parseServerEvent('{')).toBeNull();
  expect(parseServerEvent('[]')).toBeNull();
  expect(parseServerEvent('{"type":"match_ended","winnerIds":[],"reason":"draw"}')).toMatchObject({ type: 'match_ended' });
});
