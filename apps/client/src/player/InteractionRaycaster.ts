import {
  CASTLE_DATA, HEAVY_CARGO_KINDS, PLAYER_CAPSULE, aabbCenter, distanceToAabb, findDoorways, storeyFloorY, storeyFromY,
  type Aabb, type CastleData, type ClientToServerMessage, type Doorway, type FilteredRoomState, type ItemKind,
  type ItemRef, type PlayerState, type Posture, type Vec3,
} from '@dada-mistri/shared';
import { ITEM_ART } from '../util/assets.js';
import { clamp, hasLineOfSight, segmentHitsAabb, viewDirection, type Point3 } from '../util/math.js';
import { closedDoorsOf } from './LocalPlayerController.js';

/** The same reach rules as the server's `InputValidator`, so that prompts never promise too much. */
export const INTERACT_REACH = 2.2;
const DOORWAY_REACH = 2.5;
/** How far off the crosshair a target may be. Wide, because items on the floor are close by. */
const MAX_AIM_ANGLE = 0.7;

export type InteractMessage = Extract<ClientToServerMessage, { type: 'interact_world' }>;
export type InteractAction = InteractMessage['action'];

export interface Interactable {
  action: InteractAction;
  targetId: string;
  label: string;
  /** Where to aim. */
  box: Aabb;
  /** False when the server would turn it down right now. `label` says why. */
  isPossible: boolean;
}

/** Posture and predicted position of whoever wants to interact. */
export interface Actor extends Point3 {
  posture: Posture;
  isInTunnel: boolean;
  heldItem: ItemRef | null;
}

const SABOTAGE: readonly ItemKind[] = ['throw_brick', 'throw_bucket', 'throw_bottle', 'dust_pouch', 'sound_bait'];
export const isSabotageKind = (kind: ItemKind): boolean => SABOTAGE.includes(kind);

const boxAround = ({ x, y, z }: Point3, radius: number, height: number): Aabb =>
  ({ min: [x - radius, y, z - radius], max: [x + radius, y + height, z + radius] });

const chestOf = ({ x, y, z, posture }: Actor): Vec3 => [x, y + PLAYER_CAPSULE[posture].height * 0.55, z];

export function canReachPoint(actor: Actor, point: Point3, opaque: readonly Aabb[]): boolean {
  const chest = chestOf(actor);
  const target: Vec3 = [point.x, point.y + 0.3, point.z];
  return Math.hypot(chest[0] - target[0], chest[1] - target[1], chest[2] - target[2]) <= INTERACT_REACH
    && hasLineOfSight(chest, target, opaque);
}

export function canReachFixture(actor: Actor, box: Aabb, walls: readonly Aabb[]): boolean {
  const chest = chestOf(actor);
  const nearest = chest.map((value, axis) => clamp(value, box.min[axis]!, box.max[axis]!)) as unknown as Vec3;
  return distanceToAabb(box, chest) <= INTERACT_REACH
    && (hasLineOfSight(chest, nearest, walls) || hasLineOfSight(chest, aabbCenter(box), walls));
}

/** Angle between the view direction and the box, 0 when the crosshair is on it. */
export function aimAngle(eye: Vec3, direction: Vec3, box: Aabb): number {
  const reach = eye.map((value, axis) => value + direction[axis]! * INTERACT_REACH * 2) as unknown as Vec3;
  if (segmentHitsAabb(eye, reach, box) !== null) return 0;
  const center = aabbCenter(box);
  const distance = Math.hypot(center[0] - eye[0], center[1] - eye[1], center[2] - eye[2]);
  // Compare with the point of the box nearest to where the view ray passes it.
  const along = eye.map((value, axis) => value + direction[axis]! * distance);
  const nearest = along.map((value, axis) => clamp(value, box.min[axis]!, box.max[axis]!) - eye[axis]!);
  const length = Math.hypot(...nearest);
  if (length < 1e-6) return 0;
  return Math.acos(clamp(nearest.reduce((sum, value, axis) => sum + value * direction[axis]!, 0) / length, -1, 1));
}

/** Finds what the player is looking at and which message the server expects for it. */
export class InteractionRaycaster {
  private readonly walls: readonly Aabb[];
  private readonly doorways: readonly Doorway[];

  constructor(private readonly castle: CastleData = CASTLE_DATA) {
    this.walls = castle.walls.map(({ aabb }) => aabb);
    this.doorways = findDoorways(castle);
  }

  /** The target nearest to the crosshair for one kind of key press. */
  pick(
    candidates: readonly Interactable[], eye: Point3, yaw: number, pitch: number, actions: readonly InteractAction[],
  ): Interactable | null {
    const direction = viewDirection(yaw, pitch);
    let best: Interactable | null = null;
    let lowest = MAX_AIM_ANGLE;
    for (const candidate of candidates) {
      if (!actions.includes(candidate.action)) continue;
      // Between two equally good targets the possible one wins.
      const angle = aimAngle([eye.x, eye.y, eye.z], direction, candidate.box) + (candidate.isPossible ? 0 : 0.05);
      if (angle >= lowest) continue;
      lowest = angle;
      best = candidate;
    }
    return best;
  }

  /** Everything within reach. Sealed players can reach nothing, they can only struggle. */
  candidates(state: FilteredRoomState, me: PlayerState, actor: Actor): Interactable[] {
    if (me.role !== 'player' || me.capturedCellId !== null) return [];
    return [...this.items(state, actor), ...this.kickables(state, actor), ...this.escapeFixtures(state, actor), ...this.hatches(state, actor)];
  }

  /** Arming a held sound bait needs no target in the world. */
  static armHeldBait(heldItem: ItemRef | null): InteractMessage | null {
    return heldItem?.kind === 'sound_bait' ? { type: 'interact_world', action: 'use', targetId: heldItem.entityId } : null;
  }

  private items(state: FilteredRoomState, actor: Actor): Interactable[] {
    const opaque = this.opaque(state);
    const isHandFree = actor.heldItem === null;
    const result: Interactable[] = [];
    const add = (targetId: string, kind: ItemKind, at: Point3): void => {
      if (!canReachPoint(actor, at, opaque)) return;
      const tooHeavy = actor.isInTunnel && (HEAVY_CARGO_KINDS as readonly ItemKind[]).includes(kind);
      const { label } = ITEM_ART[kind];
      result.push({
        action: 'pickup', targetId, box: boxAround(at, 0.2, 0.35), isPossible: isHandFree && !tooHeavy,
        label: !isHandFree ? `${label} (your hand is full)` : tooHeavy ? `${label} (too bulky for a tunnel)` : `Take ${label}`,
      });
    };
    for (const item of state.items) add(item.entityId, item.kind, item);
    if (state.mode?.mode === 'escape') {
      for (const key of Object.values(state.mode.keys)) {
        // INV-07: a flying key cannot be caught, and its position is never sent to players anyway.
        if (key.position && (key.status === 'hidden' || key.status === 'dropped')) add(key.id, key.id, key.position);
      }
    }
    return result;
  }

  private kickables(state: FilteredRoomState, actor: Actor): Interactable[] {
    const opaque = this.opaque(state);
    const kick = (targetId: string, at: Point3, label: string): Interactable[] => (canReachPoint(actor, at, opaque)
      ? [{ action: 'kick', targetId, label, box: boxAround(at, 0.25, 0.5), isPossible: true }] : []);
    return [
      ...state.props.filter(({ size }) => size === 'small').flatMap((prop) => kick(prop.id, prop, 'Kick')),
      ...state.items.filter(({ kind }) => isSabotageKind(kind)).flatMap((item) =>
        kick(item.entityId, item, `Kick ${ITEM_ART[item.kind].label.toLowerCase()}`)),
    ];
  }

  private escapeFixtures(state: FilteredRoomState, actor: Actor): Interactable[] {
    const { mode } = state;
    if (mode?.mode !== 'escape') return [];
    const { castle } = this;
    const held = actor.heldItem?.kind ?? null;
    const result: Interactable[] = [];
    const add = (targetId: string, box: Aabb, label: string, isPossible = true): void => {
      if (canReachFixture(actor, box, this.walls)) result.push({ action: 'use', targetId, label, box, isPossible });
    };

    for (const door of castle.doors) {
      const { unlocked, keyInserted, puzzleSolved } = mode.doors[door.doorId];
      if (unlocked) continue;
      const hasKey = held === (door.doorId === 'door_1' ? 'key_1' : 'key_2');
      const label = hasKey ? (puzzleSolved ? 'Insert the key' : 'Insert the key and inspect the lock')
        : puzzleSolved ? 'Lock solved, it still needs its key'
          : keyInserted ? 'Solve the mason’s lock' : 'Inspect the mason’s lock';
      add(door.doorId, door.aabb, label, hasKey || !puzzleSolved);
    }
    for (const cell of castle.cells) {
      const prisoners = state.players.filter(({ capturedCellId }) => capturedCellId === cell.id);
      if (prisoners.length > 0) add(cell.id, cell.aabb, `Free ${prisoners.map(({ name }) => name).join(', ')}`);
    }

    if (mode.doors.door_1.unlocked && mode.doors.door_2.unlocked) {
      const { id, aabb } = castle.faucetSocket;
      if (mode.hoseState === 'unattached') {
        add(id, aabb, held === 'hose' ? 'Attach the hose' : 'The faucet needs a hose', held === 'hose');
      } else if (!mode.faucetValveOpen) {
        add(id, aabb, 'Open the valve');
      }
    }

    if (mode.bridgeProgress < 100) {
      const { id, aabb } = castle.bridgeSite;
      const { suppliesDelivered: delivered } = mode;
      const missing = (['bricks', 'cement', 'mason_tools'] as const).filter((kind) => !delivered[kind]);
      const supply = missing.find((kind) => kind === held);
      if (supply) add(id, aabb, `Deliver the ${ITEM_ART[supply].label.toLowerCase()}`);
      else if (held === 'hose' && mode.hoseState === 'attached_to_faucet') add(id, aabb, 'Connect the hose to the mixer');
      else if (missing.length === 0 && mode.hoseState === 'connected_to_bridge' && mode.faucetValveOpen) {
        add(id, aabb, 'Build the bridge (stand still, it is loud)');
      } else {
        const needs = [
          ...missing.map((kind) => ITEM_ART[kind].label.toLowerCase()),
          ...(mode.hoseState !== 'connected_to_bridge' ? ['hose'] : !mode.faucetValveOpen ? ['open valve'] : []),
        ];
        add(id, aabb, `Bridge still needs: ${needs.join(', ')}`, false);
      }
    }
    return result;
  }

  /** Tunnel hatches, unlocked faucet doors and doorways that can be slammed shut behind you. */
  private hatches(state: FilteredRoomState, actor: Actor): Interactable[] {
    const closed = new Set(closedDoorsOf(state));
    const slam = (targetId: string, box: Aabb, label: string): Interactable =>
      ({ action: 'slam', targetId, label, box, isPossible: true });
    const floorY = storeyFloorY(storeyFromY(actor.y));
    return [
      ...this.castle.tunnels.filter(({ aabb }) => canReachFixture(actor, aabb, this.walls))
        .map(({ id, aabb }) => slam(id, aabb, 'Slam the tunnel hatch')),
      ...this.castle.doors.filter(({ doorId, aabb }) => !closed.has(doorId) && canReachFixture(actor, aabb, this.walls))
        .map(({ doorId, aabb }) => slam(doorId, aabb, 'Slam the door')),
      ...this.doorways.filter(({ position: [x, y, z], doorId }) => (doorId === null || !closed.has(doorId)) && y === floorY
        && Math.hypot(x - actor.x, y - actor.y, z - actor.z) <= DOORWAY_REACH)
        .map(({ position: [x, y, z] }, index) => slam(`doorway_${index}`, boxAround({ x, y, z }, 0.6, 2.2), 'Slam the door')),
    ];
  }

  /** Walls and shut doors. The chasm does not block the view. */
  private opaque(state: FilteredRoomState): readonly Aabb[] {
    const closed = closedDoorsOf(state);
    return [...this.walls, ...this.castle.doors.filter(({ doorId }) => closed.includes(doorId)).map(({ aabb }) => aabb)];
  }
}
