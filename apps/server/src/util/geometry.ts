import {
  findRoomAt, storeyFloorY, storeyFromY, type Aabb, type CastleData, type CastleRoom, type Vec3,
} from '@dada-mistri/shared';

export interface Point3 { x: number; y: number; z: number }
/** A spot on the floor plan. */
export interface PointXZ { x: number; z: number }

/**
 * The room somebody is in, at any height above its floor. Unlike `findRoomAt` this also works near
 * the top of a flight of stairs, where the feet are already inside the slab above the room.
 */
export function roomOfFeet(castle: Pick<CastleData, 'rooms'>, { x, y, z }: Point3): CastleRoom | null {
  return findRoomAt(castle, [x, storeyFloorY(storeyFromY(y)), z]);
}

export function distance3(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function distanceXZ(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Yaw that looks along a direction: 0 is +Z and it grows towards +X, as in the shared controller. */
export function yawTowards(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}

/** Smallest absolute difference between two angles in radians. */
export function angleBetween(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

/** How far along the segment (0 to 1) it first enters the box, or null when it misses. */
export function segmentHitsAabb(from: Vec3, to: Vec3, box: Aabb): number | null {
  let enter = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis += 1) {
    const start = from[axis]!;
    const delta = to[axis]! - start;
    const min = box.min[axis]!;
    const max = box.max[axis]!;
    if (Math.abs(delta) < 1e-9) {
      if (start < min || start > max) return null;
      continue;
    }
    const t1 = (min - start) / delta;
    const t2 = (max - start) / delta;
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
    if (enter > exit) return null;
  }
  return enter;
}

export function countCrossings(from: Vec3, to: Vec3, boxes: readonly Aabb[]): number {
  return boxes.reduce((count, box) => (segmentHitsAabb(from, to, box) === null ? count : count + 1), 0);
}

export function hasLineOfSight(from: Vec3, to: Vec3, boxes: readonly Aabb[]): boolean {
  return !boxes.some((box) => segmentHitsAabb(from, to, box) !== null);
}

/** Nearest floor-plan point that is inside the box and at least `inset` from its sides. */
export function clampInside(box: Aabb, point: { x: number; z: number }, inset: number): { x: number; z: number } {
  const clamp = (value: number, min: number, max: number): number =>
    min + inset > max - inset ? (min + max) / 2 : Math.min(Math.max(value, min + inset), max - inset);
  return { x: clamp(point.x, box.min[0], box.max[0]), z: clamp(point.z, box.min[2], box.max[2]) };
}

/** Standing on the edge of a box, give or take rounding, does not count as being in it. */
const EDGE = 1e-3;

function crossesOnPlan(from: PointXZ, to: PointXZ, { min, max }: Aabb): boolean {
  return segmentHitsAabb([from.x, 0, from.z], [to.x, 0, to.z], {
    min: [min[0] + EDGE, -1, min[2] + EDGE], max: [max[0] - EDGE, 1, max[2] - EDGE],
  }) !== null;
}

/** The point itself, or the nearest allowed spot on the edge of the box it is in. */
export function moveOutside(boxes: readonly Aabb[], point: PointXZ, isAllowed: (spot: PointXZ) => boolean): PointXZ {
  const box = boxes.find((candidate) => crossesOnPlan(point, point, candidate));
  if (!box) return { x: point.x, z: point.z };
  const exits = [
    { x: box.min[0], z: point.z }, { x: box.max[0], z: point.z },
    { x: point.x, z: box.min[2] }, { x: point.x, z: box.max[2] },
  ].filter(isAllowed).sort((a, b) => distanceXZ(a, point) - distanceXZ(b, point));
  return exits[0] ?? { x: point.x, z: point.z };
}

/**
 * Shortest way from one spot to another that stays out of every box, by way of allowed box corners.
 * Ends with `to`. Empty when there is no such way.
 */
export function wayAround(
  from: PointXZ, to: PointXZ, boxes: readonly Aabb[], isAllowed: (corner: PointXZ) => boolean,
): PointXZ[] {
  const isBlocked = (a: PointXZ, b: PointXZ): boolean => boxes.some((box) => crossesOnPlan(a, b, box));
  if (!isBlocked(from, to)) return [to];
  const corners = boxes.flatMap(({ min, max }) => [
    { x: min[0], z: min[2] }, { x: min[0], z: max[2] }, { x: max[0], z: min[2] }, { x: max[0], z: max[2] },
  ]).filter(isAllowed);
  let open = [...corners, to].map((spot) => ({ spot, length: Infinity, way: [] as PointXZ[] }));
  let current = { spot: from, length: 0, way: [] as PointXZ[] };
  while (current.spot !== to) {
    for (const node of open) {
      const length = current.length + distanceXZ(current.spot, node.spot);
      if (length < node.length && !isBlocked(current.spot, node.spot)) {
        Object.assign(node, { length, way: [...current.way, node.spot] });
      }
    }
    const next = open.reduce((best, node) => (node.length < best.length ? node : best));
    if (next.length === Infinity) return [];
    open = open.filter((node) => node !== next);
    current = next;
  }
  return current.way;
}

/** Snapshot coordinates are rounded to the millimetre to keep 20 Hz messages small. */
export const round3 = (value: number): number => Math.round(value * 1000) / 1000;
