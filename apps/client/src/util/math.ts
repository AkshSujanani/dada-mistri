import type { Aabb, Vec3 } from '@dada-mistri/shared';

export interface Point3 { x: number; y: number; z: number }

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);
export const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

/** Signed shortest turn from one angle to another, in radians. */
export const angleDelta = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));
export const lerpAngle = (from: number, to: number, t: number): number => from + angleDelta(from, to) * t;

/** Frame-rate independent smoothing: the share of the remaining distance to cover in `dtSeconds`. */
export const damp = (rate: number, dtSeconds: number): number => 1 - Math.exp(-rate * dtSeconds);

export const distance3 = (a: Point3, b: Point3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Unit view vector. Yaw follows `movementBasis` (0 is +Z, growing towards +X); positive pitch looks up. */
export function viewDirection(yaw: number, pitch: number): Vec3 {
  const flat = Math.cos(pitch);
  return [Math.sin(yaw) * flat, Math.sin(pitch), Math.cos(yaw) * flat];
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

export const hasLineOfSight = (from: Vec3, to: Vec3, boxes: readonly Aabb[]): boolean =>
  !boxes.some((box) => segmentHitsAabb(from, to, box) !== null);
