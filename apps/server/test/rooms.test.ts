import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PLAYERS, type ServerToClientEvent } from '@dada-mistri/shared';
import { GameRoom, type Connection } from '../src/rooms/GameRoom.js';
import { RoomRegistry, STALE_LOBBY_MS } from '../src/rooms/RoomRegistry.js';

class FakeConnection implements Connection {
  readonly events: ServerToClientEvent[] = [];
  constructor(readonly id: string) {}
  send(event: ServerToClientEvent): void {
    this.events.push(event);
  }
  all<T extends ServerToClientEvent['type']>(type: T): Array<Extract<ServerToClientEvent, { type: T }>> {
    return this.events.filter((event): event is Extract<ServerToClientEvent, { type: T }> => event.type === type);
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fill(room: GameRoom, players: number, spectators = 0): { players: FakeConnection[]; spectators: FakeConnection[] } {
  const join = (id: string, role: 'player' | 'spectator_lobby'): FakeConnection => {
    const connection = new FakeConnection(id);
    expect(room.join(connection, id, role)).toEqual({ ok: true, role });
    return connection;
  };
  return {
    players: Array.from({ length: players }, (_, index) => join(`p${index + 1}`, 'player')),
    spectators: Array.from({ length: spectators }, (_, index) => join(`s${index + 1}`, 'spectator_lobby')),
  };
}

const tryJoin = (room: GameRoom, role: 'player' | 'spectator_lobby') => room.join(new FakeConnection('extra'), 'Extra', role);

describe('INV-01 seats', () => {
  it('takes exactly 7 players and 3 spectators', () => {
    const room = new GameRoom('AAAAAA');
    fill(room, 7, 3);
    expect(tryJoin(room, 'player')).toEqual({ ok: false, reason: 'players_full' });
    expect(tryJoin(room, 'spectator_lobby')).toEqual({ ok: false, reason: 'spectators_full' });
    expect(room.lobbySeats()).toHaveLength(10);
  });

  it('never lends an empty player seat to a spectator or the other way round', () => {
    const spectators = new GameRoom('AAAAAA');
    fill(spectators, 1, 3);
    expect(tryJoin(spectators, 'spectator_lobby')).toEqual({ ok: false, reason: 'spectators_full' });
    const players = new GameRoom('BBBBBB');
    fill(players, 7, 0);
    expect(tryJoin(players, 'player')).toEqual({ ok: false, reason: 'players_full' });
    expect(tryJoin(players, 'spectator_lobby').ok).toBe(true);
  });

  it('keeps spectator seats free however many players are eliminated', () => {
    const room = new GameRoom('AAAAAA', { mode: 'escape' });
    const { players } = fill(room, 7, 2);
    room.handle('p1', { type: 'admin_start_match' });
    const { match } = room.loop!;
    for (const id of ['p2', 'p3', 'p4', 'p5', 'p6']) match.eliminate(match.players.get(id)!);

    const roles = room.lobbySeats().map(({ role }) => role);
    expect(roles.filter((role) => role === 'eliminated_spectator')).toHaveLength(5);
    expect(roles.filter((role) => role === 'spectator_lobby')).toHaveLength(2);
    // The third guest still gets in, the fourth does not, and nobody inherits a fallen player's seat.
    expect(tryJoin(room, 'player')).toEqual({ ok: false, reason: 'match_in_progress' });
    expect(tryJoin(room, 'spectator_lobby')).toEqual({ ok: true, role: 'spectator_lobby' });
    expect(room.join(new FakeConnection('extra2'), 'Extra 2', 'spectator_lobby')).toEqual({ ok: false, reason: 'spectators_full' });

    vi.advanceTimersByTime(50);
    expect(players[1]!.all('room_snapshot').at(-1)!.state.viewerRole).toBe('eliminated_spectator');
    room.dispose();
  });

  it('gives eliminated players their seat back after the match', () => {
    const room = new GameRoom('AAAAAA', { mode: 'escape' });
    const { players: [first] } = fill(room, MAX_PLAYERS);
    room.handle('p1', { type: 'admin_start_match' });
    const { match } = room.loop!;
    for (const player of match.players.values()) match.eliminate(player);
    vi.advanceTimersByTime(100);
    expect(room.phase).toBe('ended');
    expect(first!.all('match_ended')).toEqual([{ type: 'match_ended', winnerIds: [], reason: 'all_caught' }]);
    vi.advanceTimersByTime(10_000);
    expect(room.phase).toBe('lobby');
    expect(room.lobbySeats().map(({ role }) => role)).toEqual(Array(7).fill('player'));
    room.handle('p1', { type: 'admin_start_match' });
    expect(room.phase).toBe('in_match');
    room.dispose();
  });
});

describe('room admin', () => {
  it('lets only the admin change settings, and only in the lobby', () => {
    const room = new GameRoom('AAAAAA');
    const { players: [admin, guest] } = fill(room, 2);
    room.handle('p2', { type: 'admin_update_config', config: { mode: 'survival' } });
    expect(guest!.all('error').at(-1)?.code).toBe('not_admin');
    expect(room.config.mode).toBe('escape');
    room.handle('p2', { type: 'admin_start_match' });
    expect(room.phase).toBe('lobby');

    room.handle('p1', { type: 'admin_update_config', config: { mode: 'survival' } });
    expect(guest!.all('lobby_update').at(-1)?.config.mode).toBe('survival');
    room.handle('p1', { type: 'admin_start_match' });
    expect(room.phase).toBe('in_match');
    room.handle('p1', { type: 'admin_update_config', config: { mode: 'escape' } });
    expect(admin!.all('error').at(-1)?.code).toBe('wrong_phase');
    room.handle('p1', { type: 'admin_start_match' });
    expect(admin!.all('error')).toHaveLength(2);
    expect(room.config.mode).toBe('survival');
    room.dispose();
  });

  it('hands the room over when the admin leaves', () => {
    const room = new GameRoom('AAAAAA');
    fill(room, 2, 1);
    room.leave('p1');
    expect(room.lobbySeats().filter(({ isAdmin }) => isAdmin).map(({ id }) => id)).toEqual(['p2']);
  });
});

describe('INV-08 snapshots', () => {
  it('shows a hidden key only to spectators and to survivors in its room', () => {
    const room = new GameRoom('AAAAAA', { mode: 'escape' });
    const { players: [near, far], spectators: [spectator] } = fill(room, 2, 1);
    room.handle('p1', { type: 'admin_start_match' });
    const { match, mode } = room.loop!;
    const state = mode.getState();
    if (state.mode !== 'escape') throw new Error('wrong mode');
    const key = state.keys.key_1;
    const elsewhere = match.castle.spawns.players.find(({ roomId }) => roomId !== key.roomId && roomId !== state.keys.key_2.roomId)!;
    match.placePlayer(match.players.get('p1')!, [key.x, key.y, key.z]);
    match.placePlayer(match.players.get('p2')!, elsewhere.position);
    vi.advanceTimersByTime(50);

    const keyFor = (connection: FakeConnection) => {
      const snapshot = connection.all('room_snapshot').at(-1)!.state.mode;
      return snapshot?.mode === 'escape' ? snapshot.keys.key_1 : null;
    };
    const position = { storey: key.storey, x: key.x, y: key.y, z: key.z };
    expect(keyFor(near!)).toEqual({ id: 'key_1', status: 'hidden', holderId: null, position });
    expect(keyFor(far!)).toEqual({ id: 'key_1', status: 'hidden', holderId: null, position: null });
    expect(keyFor(spectator!)?.position).toEqual(position);
    // Nothing else in the message gives the room away either.
    expect(JSON.stringify(far!.all('room_snapshot').at(-1))).not.toMatch(/nextFlightAtMs|canPickup|roomId/);
    room.dispose();
  });

  it('hides a flying key from survivors, even in the room it left, but not from spectators', () => {
    const room = new GameRoom('AAAAAA', { mode: 'escape' });
    const { players: [player], spectators: [spectator] } = fill(room, 1, 1);
    room.handle('p1', { type: 'admin_start_match' });
    room.loop!.dada.tick = () => {};
    vi.advanceTimersByTime(121_000);
    const keyFor = (connection: FakeConnection) => {
      const mode = connection.all('room_snapshot').at(-1)!.state.mode;
      return mode?.mode === 'escape' ? mode.keys.key_1 : null;
    };
    expect(keyFor(player!)).toMatchObject({ status: 'flying', position: null });
    expect(keyFor(spectator!)?.position).not.toBeNull();
    room.dispose();
  });
});

describe('disconnects and cleanup', () => {
  it('INV-02: drops the held key where the player stood', () => {
    const room = new GameRoom('AAAAAA', { mode: 'escape' });
    const { players: [, other] } = fill(room, 2);
    room.handle('p1', { type: 'admin_start_match' });
    const { match, mode } = room.loop!;
    const state = mode.getState();
    if (state.mode !== 'escape') throw new Error('wrong mode');
    const { x, y, z, storey } = state.keys.key_1;
    const holder = match.players.get('p1')!;
    match.placePlayer(holder, [x, y, z]);
    room.handle('p1', { type: 'interact_world', targetId: 'key_1', action: 'pickup' });
    vi.advanceTimersByTime(50);
    expect(holder.state.heldItem?.kind).toBe('key_1');

    room.leave('p1');
    vi.advanceTimersByTime(50);
    const snapshot = other!.all('room_snapshot').at(-1)!.state;
    expect(snapshot.mode?.mode === 'escape' && snapshot.mode.keys.key_1)
      .toEqual({ id: 'key_1', status: 'dropped', holderId: null, position: { storey, x, y, z } });
    expect(snapshot.players.map(({ id }) => id)).toEqual(['p2']);
    expect(room.lobbySeats().find(({ id }) => id === 'p1')?.connected).toBe(false);
    room.dispose();
  });

  it('creates unique six-character codes and forgets empty or stale rooms', () => {
    const registry = new RoomRegistry();
    const [empty, idle, busy] = [registry.create()!, registry.create()!, registry.create()!];
    expect(new Set([empty.code, idle.code, busy.code]).size).toBe(3);
    expect(empty.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(registry.find(` ${idle.code.toLowerCase()} `)).toBe(idle);

    idle.join(new FakeConnection('p1'), 'One', 'player');
    busy.join(new FakeConnection('p2'), 'Two', 'player');
    expect(registry.cleanup()).toEqual([]);
    expect(registry.size).toBe(2);
    vi.advanceTimersByTime(STALE_LOBBY_MS);
    busy.handle('p2', { type: 'admin_update_config', config: {} });
    expect(registry.cleanup()).toEqual([idle]);
    expect(registry.find(busy.code)).toBe(busy);
  });
});
