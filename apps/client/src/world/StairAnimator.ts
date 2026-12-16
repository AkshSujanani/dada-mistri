import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  CASTLE_DATA, STOREYS, storeyFloorY,
  type CastleData, type StairShaftState, type Storey, type StoreyPair,
} from '@dada-mistri/shared';
import type { StoreyCulling } from '../render/StoreyCulling.js';
import { lerp, type Point3 } from '../util/math.js';

export interface FlightPose {
  /** World height of the foot of the flight. */
  y: number;
  /** Small turn around the pivot, in radians. Zero at rest. */
  sway: number;
}

/**
 * Where a flight is drawn. While it shifts, its height follows the server's platform exactly, so
 * that people riding it keep their feet on the steps; the sway is only for show.
 */
export function flightPose(
  { phase, connection, nextConnection, progress }: StairShaftState, previous: StoreyPair | null, nowMs: number,
): FlightPose | null {
  const from = connection ?? previous;
  if (phase === 'shifting' && nextConnection) {
    const start = storeyFloorY((from ?? nextConnection)[0]);
    return { y: lerp(start, storeyFloorY(nextConnection[0]), progress), sway: Math.sin(progress * Math.PI) * Math.sin(nowMs / 160) * 0.012 };
  }
  if (!from) return null;
  return { y: storeyFloorY(from[0]), sway: phase === 'warning' ? Math.sin(nowMs / 45) * 0.003 * progress : 0 };
}

/** Moves the six flights of stairs between their landings. */
export class StairAnimator {
  /** Shafts that are about to move or moving, for dust and sound. */
  readonly active: Array<{ position: Point3; storey: Storey; isShifting: boolean }> = [];
  private readonly last = new Map<string, StoreyPair>();
  private readonly registered = new Map<string, number>();
  private readonly effects = new Map<string, { position: Point3; storey: Storey; isShifting: boolean }>();

  constructor(
    private readonly nodes: ReadonlyMap<string, TransformNode>, private readonly culling: StoreyCulling,
    castle: CastleData = CASTLE_DATA,
  ) {
    for (const { id, pivot: [x, , z] } of castle.stairShafts) {
      this.effects.set(id, { position: { x, y: 0, z }, storey: 1, isShifting: false });
    }
  }

  reset(): void {
    this.last.clear();
    this.active.length = 0;
  }

  update(stairs: readonly StairShaftState[], nowMs: number): void {
    this.active.length = 0;
    for (const state of stairs) {
      const node = this.nodes.get(state.id);
      const effect = this.effects.get(state.id);
      if (!node || !effect) continue;
      if (state.connection) this.last.set(state.id, state.connection);
      const previous = this.last.get(state.id) ?? null;
      const next = state.phase === 'idle' ? null : state.nextConnection;
      if (!previous && !next) continue;
      // One bit per storey. Allocate the culling list only when coverage changes.
      const mask = (previous ? (1 << previous[0]) | (1 << previous[1]) : 0)
        | (next ? (1 << next[0]) | (1 << next[1]) : 0);
      if (this.registered.get(state.id) !== mask) {
        this.registered.set(state.id, mask);
        this.culling.add(node, STOREYS.filter((storey) => mask & (1 << storey)));
      }
      if (state.phase === 'idle' && previous) {
        node.position.y = storeyFloorY(previous[0]);
        node.rotation.y = 0;
        continue;
      }
      const pose = flightPose(state, previous, nowMs);
      if (!pose) continue;
      node.position.y = pose.y;
      node.rotation.y = pose.sway;
      effect.position.y = pose.y + 2;
      effect.storey = (previous ?? next)?.[0] ?? 1;
      effect.isShifting = state.phase === 'shifting';
      this.active.push(effect);
    }
  }
}
