import {
  FALL_SPEED, MAX_MOVE_DT_MS, MAX_STEP_HEIGHT, MOVE_SPEED, PLAYER_CAPSULE, isHeavyCargoKind,
} from '../constants/physics.js';
import { storeyFloorY, storeyFromY } from '../castle/geometry.js';
import { CASTLE_BOUNDS, type Aabb, type CastleData, type CastleTunnel, type Vec3 } from '../castle/types.js';
import type { ItemRef, Posture, Storey, StoreyPair } from '../types/entities.js';
import type { DoorId } from '../types/modes.js';

/**
 * Deterministic player movement, shared by server authority and client prediction (INV-10).
 * The same body, input, time step and world always give the same result.
 */

/** A walkable stair flight, rising from the min to the max side of `footprint` along `axis`. */
export interface StairRamp {
  shaftId: string;
  footprint: Aabb;
  axis: 'x' | 'z';
  lowY: number;
  highY: number;
}

export interface CollisionWorld {
  /** Walls plus any doors that are shut. */
  solids: readonly Aabb[];
  tunnels: readonly Pick<CastleTunnel, 'id' | 'aabb'>[];
  ramps: readonly StairRamp[];
  bounds: Aabb;
}

export interface CollisionWorldOptions {
  /** Current flight of each shaft, by shaft id. Shafts that are missing or null have no stairs. */
  stairConnections: ReadonlyMap<string, StoreyPair | null>;
  /** Faucet doors that are still shut. Both by default. */
  closedDoors?: readonly DoorId[];
}

/** Rebuild this only when a stair flight or a door changes, not on every tick. */
export function createCollisionWorld(castle: CastleData, options: CollisionWorldOptions): CollisionWorld {
  const closedDoors = options.closedDoors ?? ['door_1', 'door_2'];
  const ramps: StairRamp[] = [];
  for (const shaft of castle.stairShafts) {
    const flight = options.stairConnections.get(shaft.id);
    if (!flight) continue;
    ramps.push({
      shaftId: shaft.id,
      footprint: shaft.aabb,
      axis: shaft.axis,
      lowY: storeyFloorY(flight[0]),
      highY: storeyFloorY(flight[1]),
    });
  }
  return {
    solids: [...castle.walls, ...castle.doors.filter((door) => closedDoors.includes(door.doorId))]
      .map(({ aabb }) => aabb),
    tunnels: castle.tunnels,
    ramps,
    bounds: CASTLE_BOUNDS,
  };
}

export interface CharacterBody {
  /** Feet position. */
  x: number; y: number; z: number;
  posture: Posture;
}

export interface CharacterInput {
  /** Strafe, -1 (left) to 1 (right). */
  moveX: number;
  /** -1 (backwards) to 1 (forwards). */
  moveZ: number;
  yaw: number;
  sprint: boolean;
  crouch: boolean;
  heldItem: ItemRef | null;
  /** How far a shifting staircase carried the player during this step, if they are riding one. */
  platformDelta?: Vec3;
}

export interface CharacterStepResult extends CharacterBody {
  storey: Storey;
  /** The crawl tunnel the player is in, if any. */
  tunnelId: string | null;
  /** True when heavy cargo stopped the player at a tunnel (INV-06). */
  blockedByHeavyCargo: boolean;
}

const MAX_SUBSTEP = 0.15;
const CONTACT_EPSILON = 1e-6;
/** Vertical slack so that floors and ceilings touching the capsule do not count as walls. */
const VERTICAL_SKIN = 0.05;
const MAX_SLIDE_ITERATIONS = 4;

export function carriesHeavyCargo(item: ItemRef | null): boolean {
  return item !== null && (item.isHeavyCargo || isHeavyCargoKind(item.kind));
}

/**
 * Horizontal unit vectors for a yaw in radians. Yaw 0 looks along +Z and grows towards +X. The
 * world is right-handed with Y up, so facing +Z puts the player's right hand towards -X.
 */
export function movementBasis(yaw: number): { forward: [x: number, z: number]; right: [x: number, z: number] } {
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  return { forward: [sin, cos], right: [-cos, sin] };
}

interface Point { x: number; z: number }

/** Shortest move that takes a circle out of a box, or null when they do not overlap. */
function pushOut(point: Point, radius: number, { min, max }: Aabb): Point | null {
  const dx = point.x - Math.min(Math.max(point.x, min[0]), max[0]);
  const dz = point.z - Math.min(Math.max(point.z, min[2]), max[2]);
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance >= radius - CONTACT_EPSILON) return null;
  if (distance > 0) {
    const scale = (radius - distance) / distance;
    return { x: dx * scale, z: dz * scale };
  }
  // The centre is inside the box: leave through the nearest face.
  const exits: Point[] = [
    { x: min[0] - radius - point.x, z: 0 },
    { x: max[0] + radius - point.x, z: 0 },
    { x: 0, z: min[2] - radius - point.z },
    { x: 0, z: max[2] + radius - point.z },
  ];
  return exits.reduce((best, exit) => (Math.abs(exit.x + exit.z) < Math.abs(best.x + best.z) ? exit : best));
}

function spansHeight(box: Aabb, feetY: number, height: number): boolean {
  return box.max[1] > feetY + VERTICAL_SKIN && box.min[1] < feetY + height - VERTICAL_SKIN;
}

function hitsAny(point: Point, feetY: number, posture: Posture, solids: readonly Aabb[]): boolean {
  const { radius, height } = PLAYER_CAPSULE[posture];
  return solids.some((box) => spansHeight(box, feetY, height) && pushOut(point, radius, box) !== null);
}

function slide(point: Point, feetY: number, posture: Posture, solids: readonly Aabb[], bounds: Aabb): Point {
  const { radius, height } = PLAYER_CAPSULE[posture];
  const result = { ...point };
  for (let iteration = 0; iteration < MAX_SLIDE_ITERATIONS; iteration += 1) {
    let touched = false;
    for (const box of solids) {
      if (!spansHeight(box, feetY, height)) continue;
      const push = pushOut(result, radius, box);
      if (push === null) continue;
      result.x += push.x;
      result.z += push.z;
      touched = true;
    }
    result.x = Math.min(Math.max(result.x, bounds.min[0] + radius), bounds.max[0] - radius);
    result.z = Math.min(Math.max(result.z, bounds.min[2] + radius), bounds.max[2] - radius);
    if (!touched) break;
  }
  return result;
}

function tunnelAt(
  point: Point, feetY: number, tunnels: CollisionWorld['tunnels'],
): CollisionWorld['tunnels'][number] | null {
  const { radius, height } = PLAYER_CAPSULE.crawl;
  return tunnels.find(({ aabb }) => spansHeight(aabb, feetY, height) && pushOut(point, radius, aabb) !== null) ?? null;
}

function rampHeight(ramp: StairRamp, point: Point): number | null {
  const { min, max } = ramp.footprint;
  if (point.x < min[0] || point.x > max[0] || point.z < min[2] || point.z > max[2]) return null;
  const progress = ramp.axis === 'x'
    ? (point.x - min[0]) / (max[0] - min[0])
    : (point.z - min[2]) / (max[2] - min[2]);
  return ramp.lowY + progress * (ramp.highY - ramp.lowY);
}

/** True when a flight overhead is too low to walk under. */
function isUnderStairs(point: Point, feetY: number, height: number, ramps: readonly StairRamp[]): boolean {
  return ramps.some((ramp) => {
    const y = rampHeight(ramp, point);
    return y !== null && y - feetY > MAX_STEP_HEIGHT && y - feetY < height;
  });
}

/** Moves the feet onto the stairs or floor below, falling if it is more than a step away. */
function settle(point: Point, feetY: number, dt: number, ramps: readonly StairRamp[]): number {
  for (const ramp of ramps) {
    const y = rampHeight(ramp, point);
    if (y !== null && Math.abs(y - feetY) <= MAX_STEP_HEIGHT) return y;
  }
  const floor = storeyFloorY(storeyFromY(feetY + MAX_STEP_HEIGHT));
  if (feetY - floor <= MAX_STEP_HEIGHT) return floor;
  return Math.max(feetY - FALL_SPEED * dt, floor);
}

/** The requested posture, or a lower one where a tunnel or a low ceiling forces it. */
function resolvePosture(
  point: Point, feetY: number, crouch: boolean, current: Posture, inTunnel: boolean, solids: readonly Aabb[],
): Posture {
  if (inTunnel) return 'crawl';
  const wanted: Posture = crouch ? 'crouch' : 'stand';
  if (PLAYER_CAPSULE[wanted].height <= PLAYER_CAPSULE[current].height) return wanted;
  if (!hitsAny(point, feetY, wanted, solids)) return wanted;
  if (current === 'crawl' && wanted === 'stand' && !hitsAny(point, feetY, 'crouch', solids)) return 'crouch';
  return current;
}

function moveSpeed(posture: Posture, sprint: boolean, heavy: boolean): number {
  const base = posture === 'stand' && sprint ? MOVE_SPEED.sprint : MOVE_SPEED[posture];
  return heavy ? base * MOVE_SPEED.heavyCargoMultiplier : base;
}

/** Inputs arrive from the network, so anything that is not a finite number counts as zero. */
function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Advances a player by `dtMs`, sliding along walls and following stairs. Entering a crawl tunnel
 * forces the `crawl` posture; carrying heavy cargo makes tunnels solid instead (INV-06).
 */
export function stepCharacter(
  body: CharacterBody, input: CharacterInput, dtMs: number, world: CollisionWorld,
): CharacterStepResult {
  const dt = Math.min(Math.max(finite(dtMs), 0), MAX_MOVE_DT_MS) / 1000;
  const heavy = carriesHeavyCargo(input.heldItem);
  let point: Point = { x: body.x, z: body.z };
  let y = body.y;
  let tunnel = tunnelAt(point, y, world.tunnels);
  let blockedByHeavyCargo = false;

  // Heavy cargo picked up deep inside a tunnel pins the player there until they drop it. Pushing
  // them out sideways would put them inside the masonry.
  if (heavy && tunnel !== null && pushOut(point, 2 * CONTACT_EPSILON, tunnel.aabb) !== null) {
    return { ...body, posture: 'crawl', storey: storeyFromY(y), tunnelId: tunnel.id, blockedByHeavyCargo: true };
  }

  let posture = resolvePosture(point, y, input.crouch, body.posture, tunnel !== null && !heavy, world.solids);

  const strafe = finite(input.moveX);
  const advance = finite(input.moveZ);
  const { forward, right } = movementBasis(finite(input.yaw));
  const speed = moveSpeed(posture, input.sprint, heavy) / Math.max(1, Math.sqrt(strafe * strafe + advance * advance));
  const [carryX, carryY, carryZ] = input.platformDelta ?? [0, 0, 0];
  const deltaX = (right[0] * strafe + forward[0] * advance) * speed * dt + carryX;
  const deltaZ = (right[1] * strafe + forward[1] * advance) * speed * dt + carryZ;

  const tunnelBoxes = world.tunnels.map(({ aabb }) => aabb);
  const substeps = Math.max(1, Math.ceil(Math.sqrt(deltaX * deltaX + deltaZ * deltaZ) / MAX_SUBSTEP));
  for (let substep = 0; substep < substeps; substep += 1) {
    const from = point;
    const attempt = (dx: number, dz: number): Point => {
      const target: Point = { x: from.x + dx, z: from.z + dz };
      if (tunnelAt(target, y, world.tunnels) === null) return slide(target, y, posture, world.solids, world.bounds);
      if (!heavy) return slide(target, y, 'crawl', world.solids, world.bounds);
      blockedByHeavyCargo = true;
      return slide(target, y, posture, [...world.solids, ...tunnelBoxes], world.bounds);
    };
    const { height } = PLAYER_CAPSULE[posture];
    const wasUnderStairs = isUnderStairs(from, y, height, world.ramps);
    const wasClear = !hitsAny(from, y, posture, world.solids);
    const isAllowed = (target: Point): boolean => {
      if (!wasUnderStairs && isUnderStairs(target, y, height, world.ramps)) return false;
      // Wedged in a gap narrower than the player. If they already were, let them work free.
      const targetTunnel = tunnelAt(target, y, world.tunnels);
      if (heavy && targetTunnel !== null && tunnel === null) return false;
      return !wasClear || !hitsAny(target, y, targetTunnel !== null && !heavy ? 'crawl' : posture, world.solids);
    };

    const stepX = deltaX / substeps;
    const stepZ = deltaZ / substeps;
    const candidates: Array<() => Point> = [
      () => attempt(stepX, stepZ),
      () => attempt(stepX, 0),
      () => attempt(0, stepZ),
    ];
    for (const candidate of candidates) {
      const target = candidate();
      if (isAllowed(target)) {
        point = target;
        break;
      }
    }

    y = input.platformDelta
      ? Math.min(Math.max(y + carryY / substeps, world.bounds.min[1]), world.bounds.max[1])
      : settle(point, y, dt / substeps, world.ramps);
    tunnel = tunnelAt(point, y, world.tunnels);
    posture = resolvePosture(point, y, input.crouch, posture, tunnel !== null && !heavy, world.solids);
  }

  return {
    x: point.x, y, z: point.z, posture,
    storey: storeyFromY(y),
    tunnelId: tunnel?.id ?? null,
    blockedByHeavyCargo,
  };
}
