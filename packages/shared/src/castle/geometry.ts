import type { Storey } from '../types/entities.js';
import { STOREY_COUNT, STOREY_HEIGHT, type Aabb, type Vec3 } from './types.js';

/** Absorbs float noise for positions that sit exactly on a floor. */
const FLOOR_EPSILON = 0.05;

export function storeyFromY(y: number): Storey {
  const index = Math.floor((y + FLOOR_EPSILON) / STOREY_HEIGHT);
  return (Math.min(Math.max(index, 0), STOREY_COUNT - 1) + 1) as Storey;
}

export function storeyFloorY(storey: Storey): number {
  return (storey - 1) * STOREY_HEIGHT;
}

export function aabbCenter(box: Aabb): Vec3 {
  return [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
}

export function aabbContains(box: Aabb, [x, y, z]: Vec3, margin = 0): boolean {
  return x >= box.min[0] - margin && x <= box.max[0] + margin
    && y >= box.min[1] - margin && y <= box.max[1] + margin
    && z >= box.min[2] - margin && z <= box.max[2] + margin;
}

/** True when the boxes overlap by more than `depth` on every axis. A negative depth allows gaps. */
export function aabbsOverlap(a: Aabb, b: Aabb, depth = 0): boolean {
  return [0, 1, 2].every((axis) => Math.min(a.max[axis]!, b.max[axis]!) - Math.max(a.min[axis]!, b.min[axis]!) > depth);
}

export function distanceToAabb(box: Aabb, point: Vec3): number {
  const gaps = [0, 1, 2].map((axis) => Math.max(box.min[axis]! - point[axis]!, 0, point[axis]! - box.max[axis]!));
  return Math.hypot(...gaps);
}
