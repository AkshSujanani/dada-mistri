import {
  CASTLE_BOUNDS, CASTLE_DATA, MAX_LOBBY_SEATS, MAX_PLAYERS, MAX_SPECTATORS, PROTOCOL_VERSION,
  type ClientHandshakeMessage, type ClientToServerMessage, type JoinRejectReason, type LobbySeat, type RoomConfig,
  type RoomPhase, type SeatRole, type ServerErrorCode, type ServerToClientEvent,
} from '@dada-mistri/shared';
import { queuePlayerInput } from '../engine/InputValidator.js';
import type { Audience } from '../engine/Match.js';
import { SimulationLoop } from '../engine/SimulationLoop.js';
import { VoiceSignaling } from '../signaling/VoiceSignaling.js';
import { randomSeed } from '../util/rng.js';
import { buildRoomState } from './stateFilter.js';

export const DEFAULT_CONFIG: RoomConfig = {
  mode: 'escape',
  catchRule: 'two_strikes',
  proximityVoiceEnabled: false,
  stairShiftPace: 'normal',
  survivalFogSpeed: 'normal',
};
/** How long the result stays up before everybody is back in the lobby. */
const ENDED_LINGER_MS = 10_000;
const PING_INTERVAL_MS = 500;

/** Where a room sends events. The WebSocket server provides one per client. */
export interface Connection {
  readonly id: string;
  send(event: ServerToClientEvent): void;
}

export type RoomMessage = Exclude<ClientToServerMessage, ClientHandshakeMessage | { type: 'leave_room' | 'ping' }>;

interface Seat {
  connection: Connection;
  name: string;
  role: SeatRole;
  isAdmin: boolean;
  connected: boolean;
  nextPingAtMs: number;
}

export type JoinResult = { ok: true; role: SeatRole } | { ok: false; reason: JoinRejectReason };

/** One room: its seats, its settings and, while it runs, its match. */
export class GameRoom {
  phase: RoomPhase = 'lobby';
  config: RoomConfig;
  /** The running or just finished match. */
  loop: SimulationLoop | null = null;
  lastActivityMs = Date.now();
  private readonly seats = new Map<string, Seat>();
  private readonly voice: VoiceSignaling;
  private lobbyTimer: NodeJS.Timeout | null = null;

  constructor(readonly code: string, config: Partial<RoomConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.voice = new VoiceSignaling(this);
  }

  // --- Seats (INV-01) --------------------------------------------------------------------------

  get connectedCount(): number {
    return [...this.seats.values()].filter(({ connected }) => connected).length;
  }

  /** An eliminated player still uses their own player seat, never a spectator one. */
  private countSeats(pool: 'players' | 'spectators'): number {
    return [...this.seats.values()].filter(({ role }) => (role === 'spectator_lobby') === (pool === 'spectators')).length;
  }

  join(connection: Connection, name: string, role: 'player' | 'spectator_lobby'): JoinResult {
    if (role === 'player') {
      if (this.phase !== 'lobby') return { ok: false, reason: 'match_in_progress' };
      if (this.countSeats('players') >= MAX_PLAYERS) return { ok: false, reason: 'players_full' };
    } else if (this.countSeats('spectators') >= MAX_SPECTATORS) {
      return { ok: false, reason: 'spectators_full' };
    }
    if (this.seats.size >= MAX_LOBBY_SEATS) {
      return { ok: false, reason: role === 'player' ? 'players_full' : 'spectators_full' };
    }
    const isAdmin = this.connectedCount === 0;
    this.seats.set(connection.id, { connection, name, role, isAdmin, connected: true, nextPingAtMs: 0 });
    this.lastActivityMs = Date.now();
    connection.send({
      type: 'room_joined', protocolVersion: PROTOCOL_VERSION, roomCode: this.code, selfId: connection.id,
      role, isAdmin, serverTimeMs: Date.now(),
    });
    this.announceLobby();
    return { ok: true, role };
  }

  /** Left or lost the connection. There are no session tokens, so a player cannot come back. */
  leave(id: string): void {
    const seat = this.seats.get(id);
    if (!seat?.connected) return;
    seat.connected = false;
    this.lastActivityMs = Date.now();
    if (this.phase === 'in_match' && seat.role !== 'spectator_lobby') {
      this.loop?.disconnect(id); // The seat stays listed as disconnected until the match is over.
    } else {
      this.seats.delete(id);
    }
    if (seat.isAdmin) {
      seat.isAdmin = false;
      const rest = [...this.seats.values()].filter(({ connected }) => connected);
      const heir = rest.find(({ role }) => role !== 'spectator_lobby') ?? rest[0];
      if (heir) {
        heir.isAdmin = true;
        const player = this.loop?.match.players.get(heir.connection.id);
        if (player) player.state.isAdmin = true;
      }
    }
    if (this.connectedCount === 0) this.dispose();
    else this.announceLobby();
  }

  lobbySeats(): LobbySeat[] {
    return [...this.seats].map(([id, { name, role, isAdmin, connected }]) => ({ id, name, role, isAdmin, connected }));
  }

  peer(id: string): { role: SeatRole; connected: boolean } | undefined {
    return this.seats.get(id);
  }

  /** Stops all timers. The room must not be used afterwards. */
  dispose(): void {
    this.loop?.stop();
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    this.lobbyTimer = null;
  }

  // --- Messages ----------------------------------------------------------------------------------

  handle(id: string, message: RoomMessage): void {
    const seat = this.seats.get(id);
    if (!seat?.connected) return;
    this.lastActivityMs = Date.now();
    switch (message.type) {
      case 'admin_update_config':
        if (!this.checkAdmin(id, seat)) return;
        this.config = { ...this.config, ...message.config };
        this.announceLobby();
        return;
      case 'admin_start_match':
        if (this.checkAdmin(id, seat)) this.startMatch(id);
        return;
      case 'rtc_signal':
        this.voice.relay(id, message.targetPeerId, message.signal);
        return;
      case 'quick_ping':
        this.relayPing(id, seat, message);
        return;
      default: {
        // Late inputs after an elimination or the end of a match are normal, so they get no error.
        const player = this.loop?.match.players.get(id);
        if (this.phase !== 'in_match' || seat.role !== 'player' || !player) return;
        if (message.type === 'player_input') queuePlayerInput(player, message);
        else this.loop?.enqueue(id, message);
      }
    }
  }

  sendTo(id: string, event: ServerToClientEvent): void {
    const seat = this.seats.get(id);
    if (seat?.connected) seat.connection.send(event);
  }

  sendError(id: string, code: ServerErrorCode, message: string): void {
    this.sendTo(id, { type: 'error', code, message });
  }

  private checkAdmin(id: string, seat: Seat): boolean {
    if (!seat.isAdmin) this.sendError(id, 'not_admin', 'Only the room admin can do that.');
    else if (this.phase !== 'lobby') this.sendError(id, 'wrong_phase', 'That is only possible in the lobby.');
    else return true;
    return false;
  }

  private relayPing(id: string, seat: Seat, message: Extract<ClientToServerMessage, { type: 'quick_ping' }>): void {
    const now = Date.now();
    if (this.phase !== 'in_match' || now < seat.nextPingAtMs) return;
    seat.nextPingAtMs = now + PING_INTERVAL_MS;
    const inside = (value: number, axis: 0 | 1 | 2): number =>
      Math.min(Math.max(value, CASTLE_BOUNDS.min[axis]), CASTLE_BOUNDS.max[axis]);
    const { kind, x, y, z, storey } = message;
    // Anti-ghosting: spectators may only point things out to each other.
    this.broadcast({
      type: 'player_pinged', playerId: id, kind, storey, x: inside(x, 0), y: inside(y, 1), z: inside(z, 2),
    }, seat.role === 'player' ? 'all' : 'spectators');
  }

  private broadcast(event: ServerToClientEvent, audience: Audience): void {
    for (const [id, seat] of this.seats) {
      const isIncluded = typeof audience === 'string'
        ? audience === 'all' || (audience === 'players') === (seat.role === 'player')
        : audience.includes(id);
      if (isIncluded) this.sendTo(id, event);
    }
  }

  private announceLobby(): void {
    this.broadcast({ type: 'lobby_update', phase: this.phase, config: { ...this.config }, seats: this.lobbySeats() }, 'all');
  }

  // --- Match lifecycle ---------------------------------------------------------------------------

  private startMatch(adminId: string): void {
    const players = this.lobbySeats().filter(({ role, connected }) => role === 'player' && connected);
    if (players.length === 0) {
      this.sendError(adminId, 'wrong_phase', 'At least one player is needed to start.');
      return;
    }
    this.phase = 'in_match';
    this.loop = new SimulationLoop({
      castle: CASTLE_DATA,
      config: { ...this.config },
      players,
      seed: randomSeed(),
      nowMs: Date.now(),
      send: (event, audience) => this.broadcast(event, audience),
      onEliminated: (id) => this.moveToEliminated(id),
    }, {
      onBroadcast: () => this.broadcastSnapshots(),
      onEnded: () => this.endMatch(),
      onCrashed: (error) => {
        console.error(`Room ${this.code}: the match crashed`, error);
        this.endMatch({ winnerIds: [], reason: 'server_error' });
      },
    });
    this.announceLobby();
    this.broadcastSnapshots();
    this.loop.start();
  }

  private moveToEliminated(id: string): void {
    const seat = this.seats.get(id);
    if (seat) seat.role = 'eliminated_spectator';
    this.announceLobby();
  }

  private broadcastSnapshots(): void {
    const { loop } = this;
    if (!loop) return;
    const { tick, nowMs } = loop.match;
    for (const [id, { role, connected }] of this.seats) {
      if (!connected) continue;
      this.sendTo(id, {
        type: 'room_snapshot', tick, serverTimeMs: nowMs, state: buildRoomState(loop, this.code, this.phase, { id, role }),
      });
    }
  }

  private endMatch(outcome = this.loop?.match.outcome ?? { winnerIds: [], reason: 'server_error' }): void {
    this.phase = 'ended';
    this.broadcastSnapshots();
    this.broadcast({ type: 'match_ended', ...outcome }, 'all');
    this.announceLobby();
    this.lobbyTimer = setTimeout(() => this.returnToLobby(), ENDED_LINGER_MS);
  }

  private returnToLobby(): void {
    this.lobbyTimer = null;
    this.loop = null;
    this.phase = 'lobby';
    for (const [id, seat] of this.seats) {
      if (!seat.connected) this.seats.delete(id);
      else if (seat.role === 'eliminated_spectator') seat.role = 'player';
    }
    this.announceLobby();
  }
}
