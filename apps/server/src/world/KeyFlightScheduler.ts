import { storeyFloorY, storeyFromY, type KeyId, type KeyState, type SpawnPoint, type Vec3 } from '@dada-mistri/shared';
import { isPlaying, type Match, type MatchPlayer } from '../engine/Match.js';
import { distance3, type Point3 } from '../util/geometry.js';

export const KEY_FLIGHT_INTERVAL_MS = 120_000;
export const KEY_DROP_GRACE_MS = 30_000;
export const KEY_GLIMPSE_RADIUS = 12;
const FLIGHT_DURATION_MS = [8000, 12_000] as const;
const SPLINE_SAMPLES = 48;
/** Glimpses stop before the landing, so they never give away the new hiding place (INV-08). */
const GLIMPSE_CUTOFF = 0.85;

const KEY_IDS: readonly KeyId[] = ['key_1', 'key_2'];
const otherKey = (id: KeyId): KeyId => (id === 'key_1' ? 'key_2' : 'key_1');

interface Flight {
  points: Vec3[];
  startedAtMs: number;
  durationMs: number;
  destination: SpawnPoint;
  /** When each player's last glimpse ends, so one pass gives one glimpse. */
  glimpsedUntilMs: Map<string, number>;
}

/** Samples a Catmull-Rom curve that passes through every control point. */
export function sampleCatmullRom(controls: readonly Vec3[], samples: number): Vec3[] {
  const segments = controls.length - 1;
  const at = (index: number): Vec3 => controls[Math.min(Math.max(index, 0), segments)]!;
  return Array.from({ length: samples + 1 }, (_, sample): Vec3 => {
    const position = (sample / samples) * segments;
    const index = Math.min(Math.floor(position), segments - 1);
    const t = position - index;
    const [a, b, c, d] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const blend = (axis: 0 | 1 | 2): number => 0.5 * (
      2 * b[axis] + (c[axis] - a[axis]) * t
      + (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t
      + (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
    return [blend(0), blend(1), blend(2)];
  });
}

/** Owns both Escape keys: hiding places, alternating flights through walls and drop recovery. */
export class KeyFlightScheduler {
  readonly keys: Record<KeyId, KeyState>;
  private readonly flights = new Map<KeyId, Flight>();
  private nextSlotAtMs: number;
  private lastFlown: KeyId = 'key_2';

  constructor(private readonly match: Match) {
    const first = match.rng.pick(match.castle.spawns.keys);
    const second = match.rng.pick(match.castle.spawns.keys.filter(({ roomId }) => roomId !== first.roomId));
    this.keys = { key_1: KeyFlightScheduler.hiddenAt('key_1', first), key_2: KeyFlightScheduler.hiddenAt('key_2', second) };
    this.nextSlotAtMs = match.nowMs + KEY_FLIGHT_INTERVAL_MS;
    this.updateSchedule();
  }

  tick(): void {
    const { nowMs } = this.match;
    for (const id of KEY_IDS) {
      const key = this.keys[id];
      if (key.status === 'flying') this.advance(key);
      else if (key.status === 'held') this.followHolder(key);
      else if (key.status === 'dropped' && key.nextFlightAtMs !== null && nowMs >= key.nextFlightAtMs) this.launch(key);
    }
    if (nowMs >= this.nextSlotAtMs) {
      this.nextSlotAtMs += KEY_FLIGHT_INTERVAL_MS;
      const next = this.nextToFly();
      if (next) {
        this.lastFlown = next;
        this.launch(this.keys[next]);
      }
      this.updateSchedule();
    }
  }

  /** Returns false, changing nothing, unless the key is lying still (INV-07). */
  pickUp(id: KeyId, player: MatchPlayer): boolean {
    const key = this.keys[id];
    if (!key.canPickup || (key.status !== 'hidden' && key.status !== 'dropped')) return false;
    Object.assign(key, { status: 'held', canPickup: false, holderId: player.state.id, roomId: null });
    this.followHolder(key);
    this.updateSchedule();
    return true;
  }

  /** Holder was caught, disconnected or let go. The key waits 30 s before it flies off again. */
  drop(id: KeyId, player: MatchPlayer): void {
    const { x, y, z } = player.state;
    const storey = storeyFromY(y);
    Object.assign(this.keys[id], {
      status: 'dropped', canPickup: true, holderId: null, roomId: player.roomId,
      storey, x, y: storeyFloorY(storey), z, nextFlightAtMs: this.match.nowMs + KEY_DROP_GRACE_MS,
    });
    this.updateSchedule();
  }

  /** The key stays in its lock for the rest of the match. */
  use(id: KeyId): void {
    Object.assign(this.keys[id], { status: 'used', canPickup: false, holderId: null, nextFlightAtMs: null });
    this.updateSchedule();
  }

  private static hiddenAt(id: KeyId, { storey, roomId, position: [x, y, z] }: SpawnPoint): KeyState {
    return { id, status: 'hidden', canPickup: true, roomId, storey, x, y, z, holderId: null, nextFlightAtMs: null };
  }

  /** Keys take turns. When only one of them is hidden, it takes every slot. */
  private nextToFly(): KeyId | null {
    const turn = otherKey(this.lastFlown);
    return [turn, this.lastFlown].find((id) => this.keys[id].status === 'hidden') ?? null;
  }

  private updateSchedule(): void {
    const next = this.nextToFly();
    for (const id of KEY_IDS) {
      const key = this.keys[id];
      if (key.status === 'dropped') continue; // Has its own timer.
      if (key.status !== 'hidden') key.nextFlightAtMs = null;
      else key.nextFlightAtMs = id === next ? this.nextSlotAtMs : this.nextSlotAtMs + KEY_FLIGHT_INTERVAL_MS;
    }
  }

  private launch(key: KeyState): void {
    const { match } = this;
    const { rng } = match;
    const other = this.keys[otherKey(key.id)];
    const avoid = new Set([key.roomId, other.roomId, this.flights.get(other.id)?.destination.roomId]);
    const destination = rng.pick(match.castle.spawns.keys.filter(({ roomId }) => !avoid.has(roomId)));
    const start: Vec3 = [key.x, key.y, key.z];
    const end = destination.position;
    const between = (t: number): Vec3 => [
      start[0] + (end[0] - start[0]) * t + rng.range(-5, 5),
      start[1] + (end[1] - start[1]) * t + rng.range(1, 3),
      start[2] + (end[2] - start[2]) * t + rng.range(-5, 5),
    ];
    this.flights.set(key.id, {
      points: sampleCatmullRom([start, between(0.25), between(0.5), between(0.75), end], SPLINE_SAMPLES),
      startedAtMs: match.nowMs,
      durationMs: rng.range(...FLIGHT_DURATION_MS),
      destination,
      glimpsedUntilMs: new Map(),
    });
    Object.assign(key, { status: 'flying', canPickup: false, roomId: null, holderId: null, nextFlightAtMs: null });
    this.advance(key);
  }

  private advance(key: KeyState): void {
    const flight = this.flights.get(key.id)!;
    const progress = (this.match.nowMs - flight.startedAtMs) / flight.durationMs;
    if (progress >= 1) {
      this.flights.delete(key.id);
      Object.assign(key, KeyFlightScheduler.hiddenAt(key.id, flight.destination));
      this.updateSchedule();
      return;
    }
    const exact = progress * SPLINE_SAMPLES;
    const index = Math.floor(exact);
    const [from, to] = [flight.points[index]!, flight.points[index + 1]!];
    const mix = (axis: 0 | 1 | 2): number => from[axis] + (to[axis] - from[axis]) * (exact - index);
    Object.assign(key, { x: mix(0), y: mix(1), z: mix(2), storey: storeyFromY(mix(1)) });
    this.emitGlimpses(key, flight, index);
  }

  /** Shows each player only the stretch that passes within 12 m of them, while it happens. */
  private emitGlimpses(key: KeyState, flight: Flight, index: number): void {
    const { match } = this;
    const last = Math.floor(GLIMPSE_CUTOFF * SPLINE_SAMPLES);
    const sampleMs = flight.durationMs / SPLINE_SAMPLES;
    for (const player of match.players.values()) {
      if (!isPlaying(player) || match.nowMs < (flight.glimpsedUntilMs.get(player.state.id) ?? 0)) continue;
      if (distance3(key, player.state) > KEY_GLIMPSE_RADIUS) continue;
      let end = index;
      const isNear = ([x, y, z]: Vec3): boolean => distance3({ x, y, z } satisfies Point3, player.state) <= KEY_GLIMPSE_RADIUS;
      while (end < last && isNear(flight.points[end + 1]!)) end += 1;
      if (end <= index) continue;
      const durationMs = (end - index) * sampleMs;
      flight.glimpsedUntilMs.set(player.state.id, match.nowMs + durationMs);
      match.send({
        type: 'key_glimpse', keyId: key.id, durationMs,
        splinePoints: flight.points.slice(index, end + 1).map(([x, y, z]) => [x, y, z]),
      }, [player.state.id]);
    }
  }

  private followHolder(key: KeyState): void {
    const holder = key.holderId === null ? undefined : this.match.players.get(key.holderId);
    if (!holder) return;
    const { storey, x, y, z } = holder.state;
    Object.assign(key, { storey, x, y, z });
  }
}
