import {
  MAX_INVENTORY_SLOTS, MAX_MOVE_DT_MS, PLAYER_CAPSULE, aabbCenter, distanceToAabb,
  type Aabb, type ClientToServerMessage, type RoomConfig, type Vec3,
} from '@dada-mistri/shared';
import { hasLineOfSight, type Point3 } from '../util/geometry.js';
import type { Match, MatchPlayer } from './Match.js';

export const MAX_QUEUED_INPUTS = 24;
/** How far a player can reach, from about the middle of the body. */
export const INTERACT_REACH = 2.2;
const MAX_NAME_LENGTH = 24;

type PlayerInputMessage = Extract<ClientToServerMessage, { type: 'player_input' }>;
export type SanitizedInput = Omit<PlayerInputMessage, 'type'>;

/** A message as it came off the wire: known type, unverified fields. */
type Raw = Record<string, unknown>;

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isShortString = (value: unknown, max = 64): value is string => typeof value === 'string' && value.length <= max;
const isOneOf = <T extends string>(value: unknown, options: readonly T[]): value is T =>
  (options as readonly unknown[]).includes(value);
const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

const ACTIONS = ['pickup', 'drop', 'use', 'kick', 'slam'] as const;
const PINGS = ['danger', 'dada_here', 'need_help', 'found_item'] as const;
const DOORS = ['door_1', 'door_2'] as const;

const isPoint = (raw: Raw): boolean => [raw.x, raw.y, raw.z].every(isFiniteNumber);

/** Shape checks per message type. Range checks and game rules come later. */
const SHAPE: { [T in ClientToServerMessage['type']]: (raw: Raw) => boolean } = {
  create_room: (raw) => isFiniteNumber(raw.protocolVersion) && typeof raw.name === 'string'
    && (raw.config === undefined || sanitizeConfigPatch(raw.config) !== null),
  join_room: (raw) => isFiniteNumber(raw.protocolVersion) && typeof raw.name === 'string'
    && isShortString(raw.roomCode) && isOneOf(raw.role, ['player', 'spectator_lobby']),
  leave_room: () => true,
  ping: (raw) => isFiniteNumber(raw.clientTimeMs),
  admin_update_config: (raw) => sanitizeConfigPatch(raw.config) !== null,
  admin_start_match: () => true,
  player_input: (raw) => ['seq', 'dtMs', 'moveX', 'moveZ', 'yaw', 'pitch'].every((key) => isFiniteNumber(raw[key])),
  interact_world: (raw) => isShortString(raw.targetId) && isOneOf(raw.action, ACTIONS),
  throw_held_item: (raw) => ['dirX', 'dirY', 'dirZ', 'power'].every((key) => isFiniteNumber(raw[key])),
  puzzle_submit: (raw) => isOneOf(raw.doorId, DOORS),
  capture_struggle_tick: () => true,
  voice_level: (raw) => isFiniteNumber(raw.rms),
  quick_ping: (raw) => isOneOf(raw.kind, PINGS) && isPoint(raw) && [1, 2, 3, 4, 5].includes(raw.storey as number),
  rtc_signal: (raw) => isShortString(raw.targetPeerId) && raw.signal !== undefined,
};

/** Parses one untrusted frame. Returns null for anything that is not a well-formed message. */
export function parseClientMessage(text: string): ClientToServerMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { type } = raw as Raw;
  if (typeof type !== 'string' || !Object.hasOwn(SHAPE, type)) return null;
  return SHAPE[type as ClientToServerMessage['type']](raw as Raw) ? raw as ClientToServerMessage : null;
}

/** Keeps the known fields of a config patch, or returns null if one of them has an illegal value. */
export function sanitizeConfigPatch(patch: unknown): Partial<RoomConfig> | null {
  if (typeof patch !== 'object' || patch === null) return null;
  const raw = patch as Raw;
  const options = {
    mode: ['survival', 'escape'],
    catchRule: ['capture_cell', 'two_strikes'],
    proximityVoiceEnabled: [true, false],
    stairShiftPace: ['normal', 'fast'],
    survivalFogSpeed: ['normal', 'turbo'],
  } as const satisfies { [K in keyof RoomConfig]: readonly RoomConfig[K][] };
  const result: Raw = {};
  for (const [key, allowed] of Object.entries(options)) {
    if (raw[key] === undefined) continue;
    if (!(allowed as readonly unknown[]).includes(raw[key])) return null;
    result[key] = raw[key];
  }
  return result as Partial<RoomConfig>;
}

/** A display name without control characters, or null when nothing usable is left. */
export function sanitizeName(name: string): string | null {
  const clean = name.replace(/\p{C}/gu, '').trim();
  return clean.length > 0 && clean.length <= MAX_NAME_LENGTH ? clean : null;
}

/** Clamps a movement input to legal ranges. Returns null for stale or malformed sequence numbers. */
export function sanitizePlayerInput(message: PlayerInputMessage, lastSeq: number): SanitizedInput | null {
  const { seq, dtMs, moveX, moveZ, yaw, pitch } = message;
  if (!Number.isSafeInteger(seq) || seq <= lastSeq) return null;
  if (![dtMs, moveX, moveZ, yaw, pitch].every(isFiniteNumber) || dtMs <= 0) return null;
  return {
    seq,
    dtMs: Math.min(dtMs, MAX_MOVE_DT_MS),
    moveX: clamp(moveX, -1, 1),
    moveZ: clamp(moveZ, -1, 1),
    yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)),
    pitch: clamp(pitch, -Math.PI / 2, Math.PI / 2),
    sprint: message.sprint === true,
    crouch: message.crouch === true,
    flashlight: message.flashlight === true,
  };
}

/** Queues a valid input. When a client floods the server the oldest inputs are lost, not the newest. */
export function queuePlayerInput(player: MatchPlayer, message: PlayerInputMessage): boolean {
  const input = sanitizePlayerInput(message, player.lastQueuedSeq);
  if (!input) return false;
  player.lastQueuedSeq = input.seq;
  player.inputs.push(input);
  if (player.inputs.length > MAX_QUEUED_INPUTS) player.inputs.shift();
  return true;
}

/** INV-02: a player holds at most one item. */
export function hasFreeHand(player: MatchPlayer): boolean {
  return (player.state.heldItem === null ? 0 : 1) < MAX_INVENTORY_SLOTS;
}

/** Depends on the posture: a metre above the floor of a crawl tunnel is solid masonry. */
const chestOf = ({ state: { x, y, z, posture } }: MatchPlayer): Vec3 => [x, y + PLAYER_CAPSULE[posture].height * 0.55, z];

/** True when a loose object is close enough to grab and not behind a wall. */
export function canReachPoint(match: Match, player: MatchPlayer, point: Point3): boolean {
  const chest = chestOf(player);
  const target: Vec3 = [point.x, point.y + 0.3, point.z];
  return Math.hypot(chest[0] - target[0], chest[1] - target[1], chest[2] - target[2]) <= INTERACT_REACH
    && hasLineOfSight(chest, target, match.opaque);
}

/** Like `canReachPoint`, for a fixture such as a door or the bridge site. */
export function canReachFixture(match: Match, player: MatchPlayer, box: Aabb): boolean {
  const chest = chestOf(player);
  const nearest = chest.map((value, axis) => clamp(value, box.min[axis]!, box.max[axis]!)) as unknown as Vec3;
  // Only fixed walls count, because a shut door is itself a fixture. Either line may be clear.
  const walls = match.castle.walls.map(({ aabb }) => aabb);
  return distanceToAabb(box, chest) <= INTERACT_REACH
    && (hasLineOfSight(chest, nearest, walls) || hasLineOfSight(chest, aabbCenter(box), walls));
}
