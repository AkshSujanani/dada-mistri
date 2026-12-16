import {
  BASE_LOUDNESS, LOUDNESS_DECAY_PER_METRE, STOREY_ATTENUATION, WALL_ATTENUATION, storeyFromY,
  type NoiseEvent, type NoiseKind, type Storey,
} from '@dada-mistri/shared';
import { countCrossings, distance3, type Point3 } from '../util/geometry.js';
import { isPlaying, type Match } from './Match.js';

/** Breaks ties between equally loud noises. */
const KIND_PRIORITY: Readonly<Record<NoiseKind, number>> = {
  footstep: 1, voice: 2, furniture_bump: 2, cough: 3, kick_debris: 3, door_slam: 3, bridge_build: 4,
  thrown_sabotage: 5, puzzle_alarm: 6,
};
/** Walls are counted along a line this far above the floor, low enough to pass through crawl tunnels. */
const SOUND_HEIGHT = 0.6;

export interface HeardNoise {
  event: NoiseEvent;
  /** Loudness left after distance, walls and storeys. */
  perceived: number;
}

/** Noises from most to least attention-grabbing: perceived loudness, then priority, then recency. */
export class NoisePriorityQueue {
  private readonly entries: HeardNoise[] = [];

  get size(): number {
    return this.entries.length;
  }

  push(noise: HeardNoise): void {
    const index = this.entries.findIndex((other) => NoisePriorityQueue.compare(noise, other) < 0);
    this.entries.splice(index < 0 ? this.entries.length : index, 0, noise);
  }

  pop(): HeardNoise | undefined {
    return this.entries.shift();
  }

  /** Negative when `a` should be dealt with before `b`. */
  static compare(a: HeardNoise, b: HeardNoise): number {
    return b.perceived - a.perceived
      || b.event.priority - a.event.priority
      || b.event.timestampMs - a.event.timestampMs;
  }
}

export interface NoiseInput {
  kind: NoiseKind;
  at: Point3;
  loudness?: number;
  sourceId?: string | null;
}

export class NoiseSystem {
  /** Noises made since the last `aggregate`. */
  private pending: NoiseEvent[] = [];
  /** Noises of the current tick, for the AI to hear. */
  private current: NoiseEvent[] = [];

  constructor(private readonly match: Match) {}

  emit({ kind, at, loudness = BASE_LOUDNESS[kind], sourceId = null }: NoiseInput): void {
    const level = Math.min(Math.max(loudness, 0), 100);
    if (level === 0) return;
    this.pending.push({
      kind, storey: storeyFromY(at.y), x: at.x, y: at.y, z: at.z, loudness: level,
      priority: KIND_PRIORITY[kind], timestampMs: this.match.nowMs, sourceId,
    });
  }

  /** Step 3 of the tick: publishes what was emitted since the last one. */
  aggregate(): void {
    this.current = this.pending;
    this.pending = [];
    for (const event of this.current) this.broadcast(event);
  }

  /** `hearing` above 1 stretches how far sounds carry to this listener. */
  perceivedLoudness(event: NoiseEvent, listener: Point3 & { storey: Storey }, hearing = 1): number {
    const storeys = Math.abs(event.storey - listener.storey);
    const walls = storeys > 0 ? 0 : countCrossings(
      [event.x, event.y + SOUND_HEIGHT, event.z], [listener.x, listener.y + SOUND_HEIGHT, listener.z], this.match.opaque,
    );
    const lost = distance3(event, listener) * LOUDNESS_DECAY_PER_METRE[event.kind]
      + walls * WALL_ATTENUATION + storeys * STOREY_ATTENUATION;
    return Math.max(event.loudness - lost / hearing, 0);
  }

  /** Every noise of this tick that the listener can hear, loudest first. */
  heardBy(listener: Point3 & { storey: Storey }, hearing = 1, threshold = 0): NoisePriorityQueue {
    const queue = new NoisePriorityQueue();
    for (const event of this.current) {
      const perceived = this.perceivedLoudness(event, listener, hearing);
      if (perceived > threshold) queue.push({ event, perceived });
    }
    return queue;
  }

  /** Survivors only learn about noises they can hear, and not which rival made them. */
  private broadcast(event: NoiseEvent): void {
    this.match.send({ type: 'noise_impulse', event }, 'spectators');
    const madeByPlayer = event.sourceId !== null && this.match.players.has(event.sourceId);
    for (const player of this.match.players.values()) {
      if (!isPlaying(player) || this.perceivedLoudness(event, player.state) <= 0) continue;
      const sourceId = madeByPlayer && event.sourceId !== player.state.id ? null : event.sourceId;
      this.match.send({ type: 'noise_impulse', event: { ...event, sourceId } }, [player.state.id]);
    }
  }
}
