import {
  LOUDNESS_DECAY_PER_METRE, STOREY_ATTENUATION, loudnessTier,
  type LoudnessTier, type NoiseEvent, type Storey,
} from '@dada-mistri/shared';
import { clamp, distance3, type Point3 } from '../util/math.js';

const MAX_LEVEL = 100;
/** Share of a quieter sound that adds to what is already ringing. */
const STACKING = 0.25;
/** The level halves in this time once it is quiet. */
const HALF_LIFE_MS = 450;
const SILENCE = 0.5;
const RIPPLE_MS = 900;
const MAX_RIPPLES = 6;
/** Server loudness of somebody speaking, from `ActionSystem.speak`. */
const voiceLoudness = (rms: number): number => Math.min(25 + rms * 130, 90);

export interface Ripple {
  /** 0 when it starts, 1 when it has faded. */
  age: number;
  strength: number;
  isOwn: boolean;
}

/** Drives the Sound Ripple meter: every noise is an impulse that rings on and fades. */
export class NoiseMeterController {
  private value = 0;
  private ripplesInFlight: Array<{ startedAtMs: number; strength: number; isOwn: boolean }> = [];
  private clockMs = 0;

  /** 0 to 100. */
  get level(): number {
    return this.value;
  }

  get tier(): LoudnessTier {
    return loudnessTier(this.value);
  }

  get ripples(): Ripple[] {
    return this.ripplesInFlight.map(({ startedAtMs, strength, isOwn }) =>
      ({ age: clamp((this.clockMs - startedAtMs) / RIPPLE_MS, 0, 1), strength, isOwn }));
  }

  /** The louder of two sounds dominates; the quieter one only adds a little. */
  addImpulse(loudness: number, isOwn = true): void {
    const impulse = clamp(Number.isFinite(loudness) ? loudness : 0, 0, MAX_LEVEL);
    if (impulse <= 0) return;
    this.value = Math.min(Math.max(this.value, impulse) + Math.min(this.value, impulse) * STACKING, MAX_LEVEL);
    this.ripplesInFlight.push({ startedAtMs: this.clockMs, strength: impulse / MAX_LEVEL, isOwn });
    if (this.ripplesInFlight.length > MAX_RIPPLES) this.ripplesInFlight.shift();
  }

  /** Own noises count in full, all others by how loud they are here. */
  onNoise(event: NoiseEvent, listener: Point3 & { storey: Storey }, selfId: string): void {
    const isOwn = event.sourceId === selfId;
    const lost = isOwn ? 0 : distance3(event, listener) * LOUDNESS_DECAY_PER_METRE[event.kind]
      + Math.abs(event.storey - listener.storey) * STOREY_ATTENUATION;
    this.addImpulse(event.loudness - lost, isOwn);
  }

  /** Own microphone, when proximity voice is on. Keeps the needle up without starting new ripples. */
  onVoice(rms: number): void {
    this.value = Math.max(this.value, voiceLoudness(rms));
  }

  update(dtMs: number): void {
    const elapsed = Math.max(dtMs, 0);
    this.clockMs += elapsed;
    this.value *= 0.5 ** (elapsed / HALF_LIFE_MS);
    if (this.value < SILENCE) this.value = 0;
    this.ripplesInFlight = this.ripplesInFlight.filter(({ startedAtMs }) => this.clockMs - startedAtMs < RIPPLE_MS);
  }

  reset(): void {
    this.value = 0;
    this.ripplesInFlight = [];
  }
}
