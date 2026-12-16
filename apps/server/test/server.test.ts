import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type ClientToServerMessage, type ServerToClientEvent } from '@dada-mistri/shared';
import { createServer, type GameServer } from '../src/index.js';
import { input, type EventOf } from './helpers.js';

let server: GameServer;
let port: number;
const open = new Set<TestClient>();

beforeEach(async () => {
  server = createServer();
  port = await server.listen(0, '127.0.0.1');
});
afterEach(async () => {
  for (const client of open) client.socket.terminate();
  open.clear();
  await server.close();
});

class TestClient {
  readonly events: ServerToClientEvent[] = [];
  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => this.events.push(JSON.parse(data.toString()) as ServerToClientEvent));
    open.add(this);
  }

  static async connect(): Promise<TestClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const client = new TestClient(socket);
    await once(socket, 'open');
    return client;
  }

  send(message: ClientToServerMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  all<T extends ServerToClientEvent['type']>(type: T): Array<EventOf<T>> {
    return this.events.filter((event): event is EventOf<T> => event.type === type);
  }

  /** Waits for a matching event, including ones that have already arrived. */
  async next<T extends ServerToClientEvent['type']>(type: T, matches: (event: EventOf<T>) => boolean = () => true): Promise<EventOf<T>> {
    const deadline = Date.now() + 4000;
    for (;;) {
      const found = this.all(type).find(matches);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`No ${type} arrived. Got: ${[...new Set(this.events.map((event) => event.type))]}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  static async host(config = {}): Promise<{ client: TestClient; roomCode: string; selfId: string }> {
    const client = await TestClient.connect();
    client.send({ type: 'create_room', protocolVersion: PROTOCOL_VERSION, name: 'Host', config });
    const { roomCode, selfId, isAdmin } = await client.next('room_joined');
    expect(isAdmin).toBe(true);
    return { client, roomCode, selfId };
  }

  static async guest(roomCode: string, role: 'player' | 'spectator_lobby', name = 'Guest'): Promise<{ client: TestClient; selfId: string }> {
    const client = await TestClient.connect();
    client.send({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomCode, name, role });
    const { selfId } = await client.next('room_joined');
    return { client, selfId };
  }
}

it('answers health checks', async () => {
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: 'ok', rooms: 0, clients: 0 });
  expect((await fetch(`http://127.0.0.1:${port}/secret`)).status).toBe(404);
});

it('runs a match from lobby to snapshots to disconnect', async () => {
  const host = await TestClient.host({ mode: 'survival', proximityVoiceEnabled: true });
  const guest = await TestClient.guest(host.roomCode.toLowerCase(), 'player');
  const watcher = await TestClient.guest(host.roomCode, 'spectator_lobby', 'Watcher');
  await host.client.next('lobby_update', ({ seats }) => seats.length === 3);

  host.client.send({ type: 'admin_update_config', config: { mode: 'escape' } });
  await watcher.client.next('lobby_update', ({ config }) => config.mode === 'escape');
  guest.client.send({ type: 'admin_start_match' });
  expect((await guest.client.next('error')).code).toBe('not_admin');
  host.client.send({ type: 'admin_start_match' });
  await guest.client.next('lobby_update', ({ phase }) => phase === 'in_match');

  const first = await host.client.next('room_snapshot');
  expect(first.state).toMatchObject({ roomCode: host.roomCode, viewerId: host.selfId, viewerRole: 'player', phase: 'in_match' });
  expect(first.state.players.map(({ id }) => id)).toEqual([host.selfId, guest.selfId]);
  expect(first.state.dada).not.toBeNull();

  // Movement is simulated by the server and acknowledged.
  for (let seq = 1; seq <= 20; seq += 1) host.client.send(input(seq, { moveZ: 1, yaw: 0 }));
  const moved = await host.client.next('room_snapshot', ({ state }) => state.players[0]!.lastAckInputSeq === 20);
  const [before, after] = [first.state.players[0]!, moved.state.players[0]!];
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.1);

  // Hidden keys reach spectators but not survivors in other rooms.
  const seen = await watcher.client.next('room_snapshot');
  expect(seen.state.viewerRole).toBe('spectator_lobby');
  expect(seen.state.mode?.mode === 'escape' && seen.state.mode.keys.key_1.position).not.toBeNull();

  // Voice signaling stays within each group.
  watcher.client.send({ type: 'rtc_signal', targetPeerId: host.selfId, signal: 'ghosting' });
  guest.client.send({ type: 'rtc_signal', targetPeerId: host.selfId, signal: 'hello' });
  expect(await host.client.next('rtc_signal')).toEqual({ type: 'rtc_signal', fromPeerId: guest.selfId, signal: 'hello' });
  expect(host.client.all('rtc_signal')).toHaveLength(1);

  // About 20 snapshots per second.
  const count = host.client.all('room_snapshot').length;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const perSecond = host.client.all('room_snapshot').length - count;
  expect(perSecond).toBeGreaterThanOrEqual(12);
  expect(perSecond).toBeLessThanOrEqual(25);

  guest.client.socket.close();
  await host.client.next('room_snapshot', ({ state }) => state.players.length === 1);
  const late = await TestClient.connect();
  late.send({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomCode: host.roomCode, name: 'Late', role: 'player' });
  expect((await late.next('join_rejected')).reason).toBe('match_in_progress');

  host.client.send({ type: 'leave_room' });
  watcher.client.socket.close();
  const deadline = Date.now() + 2000;
  while (server.registry.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(server.registry.size).toBe(0);
});

it('INV-01: turns away the 8th player and the 4th spectator', async () => {
  const { roomCode } = await TestClient.host();
  for (let index = 0; index < 6; index += 1) await TestClient.guest(roomCode, 'player');
  for (let index = 0; index < 3; index += 1) await TestClient.guest(roomCode, 'spectator_lobby');
  for (const [role, reason] of [['player', 'players_full'], ['spectator_lobby', 'spectators_full']] as const) {
    const client = await TestClient.connect();
    client.send({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomCode, name: 'Extra', role });
    expect((await client.next('join_rejected')).reason).toBe(reason);
  }
});

it('rejects bad handshakes and survives garbage', async () => {
  const client = await TestClient.connect();
  client.send({ type: 'create_room', protocolVersion: 999, name: 'A' });
  await client.next('join_rejected', ({ reason }) => reason === 'protocol_mismatch');
  client.send({ type: 'create_room', protocolVersion: PROTOCOL_VERSION, name: '   ' });
  await client.next('join_rejected', ({ reason }) => reason === 'invalid_name');
  client.send({ type: 'join_room', protocolVersion: PROTOCOL_VERSION, roomCode: 'ZZZZZZ', name: 'A', role: 'player' });
  await client.next('join_rejected', ({ reason }) => reason === 'room_not_found');
  client.send({ type: 'admin_start_match' });
  await client.next('error', ({ code }) => code === 'not_in_room');
  client.socket.send('{"type":');
  await client.next('error', ({ code }) => code === 'bad_message');
  client.socket.send(Buffer.from([1, 2, 3]));
  client.send({ type: 'ping', clientTimeMs: 42 });
  expect((await client.next('pong')).clientTimeMs).toBe(42);

  // An oversized frame costs the sender their connection and nobody else's.
  client.socket.on('error', () => {});
  client.socket.send('x'.repeat(100_000));
  await once(client.socket, 'close');
  expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
});

it('limits how many messages one client can send', async () => {
  const client = await TestClient.connect();
  for (let index = 0; index < 600; index += 1) client.send({ type: 'ping', clientTimeMs: index });
  await client.next('error', ({ code }) => code === 'rate_limited');
  expect(client.all('pong').length).toBeLessThan(600);
});

it('starts from the command line on PORT and stops on SIGTERM', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '../src/index.ts')], {
    env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const [line] = await once(child.stdout, 'data') as [Buffer];
    const started = /listening on port (\d+)/.exec(line.toString());
    expect(started).not.toBeNull();
    expect((await fetch(`http://127.0.0.1:${started![1]}/health`)).status).toBe(200);
    child.kill('SIGTERM');
    expect(await once(child, 'exit')).toEqual([0, null]);
  } finally {
    child.kill('SIGKILL');
  }
}, 20_000);
