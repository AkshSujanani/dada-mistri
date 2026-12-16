import { storeyFromY, type KeyId } from '@dada-mistri/shared';
import type { MovingSource, SpatialAudioEngine } from '../audio/SpatialAudioEngine.js';
import type { EffectsManager, Trail } from '../render/EffectsManager.js';
import { clamp, lerp, type Point3 } from '../util/math.js';
import type { ModelInstance, ModelLibrary } from './ModelLibrary.js';

/** A point along evenly timed samples, `progress` from 0 to 1. */
export function pointOnSpline(points: ReadonlyArray<readonly [number, number, number]>, progress: number): Point3 {
  const exact = clamp(progress, 0, 1) * (points.length - 1);
  const index = Math.min(Math.floor(exact), Math.max(points.length - 2, 0));
  const from = points[index] ?? [0, 0, 0];
  const to = points[index + 1] ?? from;
  const t = exact - index;
  return { x: lerp(from[0], to[0], t), y: lerp(from[1], to[1], t), z: lerp(from[2], to[2], t) };
}

interface Flight {
  points: Array<[number, number, number]>;
  startedAtMs: number;
  durationMs: number;
  key: ModelInstance;
  trail: Trail;
  chime: MovingSource | null;
}

/**
 * Shows the short stretch of a key flight that the server lets this player glimpse. The key passes
 * through walls and is gone when the glimpse ends: where it lands stays secret (INV-08).
 */
export class KeyFlightRenderer {
  private readonly flights = new Map<KeyId, Flight>();

  constructor(
    private readonly library: ModelLibrary, private readonly effects: EffectsManager, private readonly audio: SpatialAudioEngine,
  ) {}

  glimpse(keyId: KeyId, points: Array<[number, number, number]>, durationMs: number, nowMs: number): void {
    this.end(keyId);
    if (points.length < 2 || durationMs <= 0) return;
    const key = this.library.instantiate('key_ornate');
    const start = pointOnSpline(points, 0);
    this.flights.set(keyId, {
      points, startedAtMs: nowMs, durationMs, key, trail: this.effects.createTrail(key.root),
      chime: this.audio.keyChime(start, storeyFromY(start.y)),
    });
  }

  update(nowMs: number): void {
    for (const [keyId, { points, startedAtMs, durationMs, key, chime }] of this.flights) {
      const progress = (nowMs - startedAtMs) / durationMs;
      if (progress >= 1) {
        this.end(keyId);
        continue;
      }
      const at = pointOnSpline(points, progress);
      const ahead = pointOnSpline(points, progress + 0.02);
      key.root.position.set(at.x, at.y, at.z);
      key.root.rotation.set(nowMs / 190, Math.atan2(ahead.x - at.x, ahead.z - at.z), nowMs / 310);
      chime?.move(at, storeyFromY(at.y));
    }
  }

  reset(): void {
    for (const keyId of [...this.flights.keys()]) this.end(keyId);
  }

  private end(keyId: KeyId): void {
    const flight = this.flights.get(keyId);
    if (!flight) return;
    this.flights.delete(keyId);
    flight.trail.stop();
    flight.chime?.stop();
    flight.key.dispose();
  }
}
