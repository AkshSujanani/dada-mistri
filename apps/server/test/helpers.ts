import {
  CASTLE_DATA, aabbCenter, storeyFloorY,
  type ClientToServerMessage, type ItemKind, type RoomConfig, type ServerToClientEvent, type Vec3,
} from '@dada-mistri/shared';
import type { ActionMessage } from '../src/engine/ActionSystem.js';
import { queuePlayerInput } from '../src/engine/InputValidator.js';
import { Match, type Audience, type MatchPlayer } from '../src/engine/Match.js';
import { SimulationLoop } from '../src/engine/SimulationLoop.js';
import { DEFAULT_CONFIG } from '../src/rooms/GameRoom.js';

export interface Sent { event: ServerToClientEvent; audience: Audience }
export type EventOf<T extends ServerToClientEvent['type']> = Extract<ServerToClientEvent, { type: T }>;

export function eventsOf<T extends ServerToClientEvent['type']>(sent: readonly Sent[], type: T): Array<EventOf<T>> {
  return sent.map(({ event }) => event).filter((event): event is EventOf<T> => event.type === type);
}

const players = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `p${index + 1}`, name: `Player ${index + 1}`, isAdmin: index === 0 }));

/** Match state on its own, for testing one subsystem. Players stand at the origin of storey 1. */
export function makeMatch(config: Partial<RoomConfig> = {}, count = 1, seed = 1): { match: Match; sent: Sent[] } {
  const sent: Sent[] = [];
  const match = new Match({
    castle: CASTLE_DATA, config: { ...DEFAULT_CONFIG, ...config }, players: players(count), seed, nowMs: 1_000_000,
    send: (event, audience) => sent.push({ event, audience }),
  });
  return { match, sent };
}

/** A complete simulation that tests step by hand. Dada Mistri is parked unless a test wants him. */
export function makeLoop(
  config: Partial<RoomConfig> = {}, count = 2, { seed = 1, dada = false, castle = CASTLE_DATA } = {},
): { loop: SimulationLoop; match: Match; sent: Sent[]; player: (index: number) => MatchPlayer } {
  const sent: Sent[] = [];
  const loop = new SimulationLoop({
    castle, config: { ...DEFAULT_CONFIG, ...config }, players: players(count), seed, nowMs: 1_000_000,
    send: (event, audience) => sent.push({ event, audience }),
  });
  if (!dada) loop.dada.tick = () => {};
  return { loop, match: loop.match, sent, player: (index) => loop.match.players.get(`p${index}`)! };
}

export function steps(loop: SimulationLoop, ms: number): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) loop.step();
}

/** Performs an action and runs the tick that handles it. */
export function act(loop: SimulationLoop, player: MatchPlayer, message: ActionMessage): void {
  loop.enqueue(player.state.id, message);
  loop.step();
}

export const use = (targetId: string): ActionMessage => ({ type: 'interact_world', action: 'use', targetId });
export const pickup = (targetId: string): ActionMessage => ({ type: 'interact_world', action: 'pickup', targetId });

type PlayerInput = Extract<ClientToServerMessage, { type: 'player_input' }>;
export const input = (seq: number, extra: Partial<PlayerInput> = {}): PlayerInput => ({
  type: 'player_input', seq, dtMs: 50, moveX: 0, moveZ: 0, yaw: 0, pitch: 0,
  sprint: false, crouch: false, flashlight: false, ...extra,
});

export function walk(loop: SimulationLoop, player: MatchPlayer, ms: number, extra: Partial<PlayerInput>): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    queuePlayerInput(player, input(player.lastQueuedSeq + 1, { moveZ: 1, ...extra }));
    loop.step();
  }
}

export function give(match: Match, player: MatchPlayer, kind: ItemKind): string {
  player.state.heldItem = match.createItem(kind);
  return player.state.heldItem.entityId;
}

export const YAW = { plusX: Math.PI / 2, minusX: -Math.PI / 2, plusZ: 0, minusZ: Math.PI };

/** Middle of a room's floor. */
export function roomCenter(roomId: string): Vec3 {
  const room = CASTLE_DATA.rooms.find(({ id }) => id === roomId)!;
  const [x, , z] = aabbCenter(room.aabb);
  return [x, storeyFloorY(room.storey), z];
}
