import type {
  DadaMistriState, FilteredRoomState, PlayerState, PropState, StairShaftState, WorldItemState,
} from '@dada-mistri/shared';
import { clamp, distance3, lerp, lerpAngle, type Point3 } from '../util/math.js';

export const INTERPOLATION_DELAY_MS = 100;
const MAX_BUFFERED = 40;
/** Moving further than this between two snapshots is a teleport (respawn, cell, relocation). */
const TELEPORT_DISTANCE = 3;
/** Keep moving along the last known velocity for this long when snapshots are late. */
const MAX_EXTRAPOLATION_MS = 100;
/** The estimate follows a slower network this quickly, per snapshot. */
const OFFSET_DRIFT = 0.02;
const CLOCK_JUMP_MS = 1000;

interface Frame { tick: number; serverTimeMs: number; state: FilteredRoomState }

/** Remote state at one moment. Everything that is not a position comes from the newer snapshot. */
export interface InterpolatedState {
  serverTimeMs: number;
  players: PlayerState[];
  dada: DadaMistriState | null;
  props: PropState[];
  items: WorldItemState[];
  stairs: StairShaftState[];
  bridgeProgress: number | null;
}

function blendPoint<T extends Point3>(from: T | undefined, to: T, t: number): T {
  if (!from || t === 1) return to;
  if (distance3(from, to) > TELEPORT_DISTANCE) return t < 1 ? from : to;
  return { ...to, x: lerp(from.x, to.x, t), y: lerp(from.y, to.y, t), z: lerp(from.z, to.z, t) };
}

// Snapshots normally keep the same order. Only index a list when membership
// or ordering changes, and reuse that index for all samples of the frame.
const indexes = new WeakMap<readonly object[], Map<string, object>>();
function previousEntry<T extends object>(list: readonly T[], index: number, id: string, idOf: (entry: T) => string): T | undefined {
  const candidate = list[index];
  if (candidate && idOf(candidate) === id) return candidate;
  let entries = indexes.get(list);
  if (!entries) {
    entries = new Map();
    for (const entry of list) entries.set(idOf(entry), entry);
    indexes.set(list, entries);
  }
  return entries.get(id) as T | undefined;
}

const byId = (entry: { id: string }): string => entry.id;
const byEntityId = (entry: WorldItemState): string => entry.entityId;

function blendList<T extends Point3>(
  from: readonly T[], to: readonly T[], t: number, idOf: (entry: T) => string, finish?: (a: T, b: T, blended: T) => T,
): T[] {
  return to.map((entry, index) => {
    const previous = previousEntry(from, index, idOf(entry), idOf);
    // Most props never move, so skip the copy for them.
    if (!previous || (previous.x === entry.x && previous.y === entry.y && previous.z === entry.z && !finish)) return entry;
    const blended = blendPoint(previous, entry, t);
    return finish ? finish(previous, entry, blended) : blended;
  });
}

const turn = <T extends { yaw: number }>(a: T, b: T, blended: T, t: number): T =>
  ({ ...blended, yaw: lerpAngle(a.yaw, b.yaw, Math.min(t, 1)) });

function blendStairs(from: readonly StairShaftState[], to: readonly StairShaftState[], t: number): StairShaftState[] {
  return to.map((shaft, index) => {
    if (shaft.phase === 'idle') return shaft;
    const previous = previousEntry(from, index, shaft.id, byId);
    if (!previous || previous.phase !== shaft.phase) return shaft;
    return { ...shaft, progress: clamp(lerp(previous.progress, shaft.progress, t), 0, 1) };
  });
}

/**
 * Buffers 20 Hz snapshots and plays them back about 100 ms in the past, so that remote characters
 * move smoothly at any frame rate. All times passed in are local clock readings.
 */
export class SnapshotInterpolator {
  private frames: Frame[] = [];
  /** Local clock minus server clock, including the shortest seen transit time. */
  private offsetMs: number | null = null;

  constructor(private readonly delayMs = INTERPOLATION_DELAY_MS) {}

  get latest(): FilteredRoomState | null {
    return this.frames.at(-1)?.state ?? null;
  }

  get size(): number {
    return this.frames.length;
  }

  push(tick: number, serverTimeMs: number, state: FilteredRoomState, nowMs: number): void {
    const last = this.frames.at(-1);
    const sample = nowMs - serverTimeMs;
    const jumped = this.offsetMs !== null && Math.abs(sample - this.offsetMs) > CLOCK_JUMP_MS;
    // A tick that runs backwards means that a new match has started.
    if (jumped || (last && tick < last.tick)) this.reset();
    else if (last && tick === last.tick) {
      last.state = state; // The final snapshot of a match repeats its last tick.
      return;
    }
    if (this.offsetMs === null || sample < this.offsetMs) this.offsetMs = sample;
    else this.offsetMs += (sample - this.offsetMs) * OFFSET_DRIFT;
    this.frames.push({ tick, serverTimeMs, state });
    if (this.frames.length > MAX_BUFFERED) this.frames.shift();
  }

  reset(): void {
    this.frames = [];
    this.offsetMs = null;
  }

  /** The server clock right now, as well as it is known. */
  serverNow(nowMs: number): number {
    return nowMs - (this.offsetMs ?? nowMs - Date.now());
  }

  sample(nowMs: number): InterpolatedState | null {
    const newest = this.frames.at(-1);
    if (!newest) return null;
    const target = this.serverNow(nowMs) - this.delayMs;
    // Drop frames that are no longer needed: keep one at or before the target.
    while (this.frames.length > 2 && this.frames[1]!.serverTimeMs <= target) this.frames.shift();

    const from = this.frames[0]!, to = this.frames[1];
    if (!to || target <= from.serverTimeMs) return this.blend(from, from, 0, Math.min(target, from.serverTimeMs));
    const span = Math.max(to.serverTimeMs - from.serverTimeMs, 1);
    const limit = 1 + MAX_EXTRAPOLATION_MS / span;
    return this.blend(from, to, clamp((target - from.serverTimeMs) / span, 0, limit), target);
  }

  private blend(from: Frame, to: Frame, t: number, serverTimeMs: number): InterpolatedState {
    const a = from.state;
    const b = to.state;
    const earlier = a.mode?.mode === 'escape' ? a.mode.bridgeProgress : null;
    const later = b.mode?.mode === 'escape' ? b.mode.bridgeProgress : null;
    const dada = b.dada && blendPoint(a.dada ?? undefined, b.dada, t);
    return {
      serverTimeMs,
      players: blendList(a.players, b.players, t, byId, (p, q, blended) => ({
        ...blended, yaw: lerpAngle(p.yaw, q.yaw, Math.min(t, 1)), pitch: lerp(p.pitch, q.pitch, Math.min(t, 1)),
      })),
      dada: dada && a.dada && b.dada ? turn(a.dada, b.dada, dada, t) : dada,
      props: blendList(a.props, b.props, t, byId),
      items: blendList(a.items, b.items, t, byEntityId),
      stairs: blendStairs(a.stairs, b.stairs, t),
      bridgeProgress: earlier === null || later === null ? later : clamp(lerp(earlier, later, t), 0, 100),
    };
  }
}
