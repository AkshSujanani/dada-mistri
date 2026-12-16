import { MAX_STEP_HEIGHT, storeyFloorY, type CastleStairShaft, type StoreyPair } from '@dada-mistri/shared';
import type { Point3 } from '../util/geometry.js';

/** Height of a flight above a floor-plan point, or null outside the shaft. */
export function flightHeightAt(shaft: CastleStairShaft, lowY: number, highY: number, point: { x: number; z: number }): number | null {
  const { min, max } = shaft.aabb;
  if (point.x < min[0] || point.x > max[0] || point.z < min[2] || point.z > max[2]) return null;
  const progress = shaft.axis === 'x'
    ? (point.x - min[0]) / (max[0] - min[0])
    : (point.z - min[2]) / (max[2] - min[2]);
  return lowY + progress * (highY - lowY);
}

export function isOnFlight(shaft: CastleStairShaft, flight: StoreyPair, feet: Point3): boolean {
  const y = flightHeightAt(shaft, storeyFloorY(flight[0]), storeyFloorY(flight[1]), feet);
  return y !== null && Math.abs(y - feet.y) <= MAX_STEP_HEIGHT;
}
