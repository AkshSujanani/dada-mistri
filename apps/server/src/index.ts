import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import {
  PROTOCOL_VERSION, type ClientHandshakeMessage, type JoinRejectReason, type ServerToClientEvent,
} from '@dada-mistri/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseClientMessage, sanitizeConfigPatch, sanitizeName } from './engine/InputValidator.js';
import type { Connection, GameRoom } from './rooms/GameRoom.js';
import { RoomRegistry } from './rooms/RoomRegistry.js';

const DEFAULT_PORT = 3001;
/** Large enough for an SDP offer, the biggest legitimate message. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** Messages per second one client may send, and how many it may save up. */
const MESSAGE_RATE = 150;
const MESSAGE_BURST = 300;
/** A client this far behind skips snapshots until it has caught up. */
const MAX_BUFFERED_BYTES = 512 * 1024;
const HEARTBEAT_MS = 15_000;
const CLEANUP_MS = 30_000;

const REJECTIONS: Readonly<Record<JoinRejectReason, string>> = {
  room_not_found: 'There is no room with this code.',
  players_full: 'All player seats are taken.',
  spectators_full: 'All spectator seats are taken.',
  match_in_progress: 'The match has already started. You can still join as a spectator.',
  invalid_name: 'Please choose a name of 1 to 24 characters.',
  protocol_mismatch: 'Your game version does not match the server. Please reload.',
};

/** One browser. It is in at most one room at a time. */
class Client implements Connection {
  readonly id = randomUUID();
  room: GameRoom | null = null;
  isAlive = true;
  private tokens = MESSAGE_BURST;
  private refilledAtMs = Date.now();
  private warnedAtMs = 0;

  constructor(private readonly socket: WebSocket, private readonly registry: RoomRegistry) {}

  send(event: ServerToClientEvent): void {
    if (this.socket.readyState !== this.socket.OPEN) return;
    if (event.type === 'room_snapshot' && this.socket.bufferedAmount > MAX_BUFFERED_BYTES) return;
    this.socket.send(JSON.stringify(event));
  }

  receive(text: string): void {
    if (!this.takeToken()) {
      const now = Date.now();
      if (now - this.warnedAtMs > 1000) {
        this.warnedAtMs = now;
        this.send({ type: 'error', code: 'rate_limited', message: 'Too many messages.' });
      }
      return;
    }
    const message = parseClientMessage(text);
    if (!message) {
      this.send({ type: 'error', code: 'bad_message', message: 'The message could not be understood.' });
    } else if (message.type === 'ping') {
      this.send({ type: 'pong', clientTimeMs: message.clientTimeMs, serverTimeMs: Date.now() });
    } else if (message.type === 'create_room' || message.type === 'join_room') {
      if (this.room) this.send({ type: 'error', code: 'wrong_phase', message: 'Leave the current room first.' });
      else this.enterRoom(message);
    } else if (!this.room) {
      this.send({ type: 'error', code: 'not_in_room', message: 'Create or join a room first.' });
    } else if (message.type === 'leave_room') {
      this.leaveRoom();
    } else if (message.type === 'admin_update_config') {
      this.room.handle(this.id, { type: message.type, config: sanitizeConfigPatch(message.config) ?? {} });
    } else {
      this.room.handle(this.id, message);
    }
  }

  leaveRoom(): void {
    const { room } = this;
    this.room = null;
    room?.leave(this.id);
    if (room?.connectedCount === 0) this.registry.remove(room);
  }

  ping(): void {
    if (!this.isAlive) {
      this.socket.terminate();
      return;
    }
    this.isAlive = false;
    this.socket.ping();
  }

  private enterRoom(message: ClientHandshakeMessage): void {
    const reject = (reason: JoinRejectReason): void =>
      this.send({ type: 'join_rejected', reason, message: REJECTIONS[reason] });
    if (message.protocolVersion !== PROTOCOL_VERSION) return reject('protocol_mismatch');
    const name = sanitizeName(message.name);
    if (name === null) return reject('invalid_name');

    if (message.type === 'create_room') {
      const room = this.registry.create(sanitizeConfigPatch(message.config ?? {}) ?? {});
      if (!room) {
        this.send({ type: 'error', code: 'rate_limited', message: 'The server is full. Please try again later.' });
        return;
      }
      this.room = room;
      room.join(this, name, 'player');
      return;
    }
    const room = this.registry.find(message.roomCode);
    if (!room) return reject('room_not_found');
    const result = room.join(this, name, message.role === 'player' ? 'player' : 'spectator_lobby');
    if (result.ok) this.room = room;
    else reject(result.reason);
  }

  private takeToken(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.tokens + ((now - this.refilledAtMs) / 1000) * MESSAGE_RATE, MESSAGE_BURST);
    this.refilledAtMs = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface GameServer {
  readonly http: Server;
  readonly registry: RoomRegistry;
  /** Resolves to the port in use, which is a free one when `port` is 0. */
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

/** Builds the HTTP and WebSocket server without listening yet. */
export function createServer(): GameServer {
  const registry = new RoomRegistry();
  const clients = new Set<Client>();
  const startedAtMs = Date.now();

  const http = createHttpServer((request, response) => {
    const isHealth = request.method === 'GET' && request.url?.split('?')[0] === '/health';
    response.writeHead(isHealth ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(isHealth
      ? { status: 'ok', protocolVersion: PROTOCOL_VERSION, rooms: registry.size, clients: clients.size, uptimeMs: Date.now() - startedAtMs }
      : { error: 'not_found' }));
  });

  const sockets = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  sockets.on('connection', (socket) => {
    const client = new Client(socket, registry);
    clients.add(client);
    socket.on('message', (data, isBinary) => {
      client.isAlive = true;
      try {
        client.receive(isBinary ? '' : data.toString());
      } catch (error) {
        console.error('Failed to handle a message', error);
        client.send({ type: 'error', code: 'internal', message: 'Something went wrong on the server.' });
      }
    });
    socket.on('pong', () => {
      client.isAlive = true;
    });
    // `close` always follows, also for oversized frames.
    socket.on('error', () => {});
    socket.on('close', () => {
      clients.delete(client);
      client.leaveRoom();
    });
  });
  // The HTTP server reports the same errors (for instance a port that is in use) through `listen`.
  sockets.on('error', () => {});

  const heartbeat = setInterval(() => clients.forEach((client) => client.ping()), HEARTBEAT_MS);
  const cleanup = setInterval(() => {
    const closed = new Set(registry.cleanup());
    for (const client of clients) {
      if (!client.room || !closed.has(client.room)) continue;
      client.room = null;
      client.send({ type: 'error', code: 'not_in_room', message: 'The room was closed because nobody used it.' });
    }
  }, CLEANUP_MS);

  return {
    http,
    registry,
    listen: (port = DEFAULT_PORT, host) => new Promise((resolve, reject) => {
      http.once('error', reject);
      http.listen(port, host, () => {
        http.off('error', reject);
        resolve((http.address() as AddressInfo).port);
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(heartbeat);
      clearInterval(cleanup);
      registry.dispose();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      http.close(() => resolve());
      http.closeAllConnections();
    }),
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Invalid PORT: ${process.env.PORT}`);
  const server = createServer();
  console.log(`Dada Mistri server listening on port ${await server.listen(port)}`);
  const shutDown = (): void => {
    void server.close().then(() => process.exit(0));
  };
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
}

const entryPoint = process.argv[1];
if (entryPoint && import.meta.url === pathToFileURL(realpathSync(entryPoint)).href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
