import type { NoiseEvent } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { NoiseMeterController } from '../src/audio/NoiseMeterController.js';
import { occlusionCutoff } from '../src/audio/SpatialAudioEngine.js';

const noise = (extra: Partial<NoiseEvent> = {}): NoiseEvent =>
  ({ kind: 'kick_debris', storey: 1, x: 0, y: 0, z: 0, loudness: 60, priority: 3, timestampMs: 0, sourceId: 'me', ...extra });
const here = { x: 0, y: 0, z: 0, storey: 1 } as const;

describe('NoiseMeterController', () => {
  it('accumulates impulses: the louder one dominates and the total is capped', () => {
    const meter = new NoiseMeterController();
    meter.addImpulse(40);
    expect(meter.level).toBe(40);
    meter.addImpulse(20);
    expect(meter.level).toBe(45);
    meter.addImpulse(60);
    expect(meter.level).toBeCloseTo(71.25);
    for (let index = 0; index < 20; index += 1) meter.addImpulse(95);
    expect(meter.level).toBe(100);
    expect(meter.ripples.length).toBeLessThanOrEqual(6);
  });

  it('decays by half every 450 ms at any frame rate, down to silence', () => {
    const [coarse, fine] = [new NoiseMeterController(), new NoiseMeterController()];
    for (const meter of [coarse, fine]) meter.addImpulse(80);
    coarse.update(450);
    for (let frame = 0; frame < 45; frame += 1) fine.update(10);
    expect(coarse.level).toBeCloseTo(40);
    expect(fine.level).toBeCloseTo(40);
    coarse.update(10_000);
    expect(coarse).toMatchObject({ level: 0, tier: 'silent', ripples: [] });
  });

  it('names the tiers of the shared loudness scale', () => {
    const tierOf = (loudness: number) => {
      const meter = new NoiseMeterController();
      meter.addImpulse(loudness);
      return meter.tier;
    };
    expect([3, 20, 45, 75, 95].map(tierOf)).toEqual(['silent', 'low', 'medium', 'high', 'very_high']);
  });

  it('counts own noises in full and others by distance and storey', () => {
    const levelOf = (event: NoiseEvent) => {
      const meter = new NoiseMeterController();
      meter.onNoise(event, here, 'me');
      return meter.level;
    };
    expect(levelOf(noise({ x: 10 }))).toBe(60);
    expect(levelOf(noise({ x: 10, sourceId: null }))).toBe(40);
    expect(levelOf(noise({ x: 10, sourceId: null, storey: 2 }))).toBe(15);
    expect(levelOf(noise({ x: 40, sourceId: null }))).toBe(0);
  });

  it('ignores nonsense and moves its ripples outwards', () => {
    const meter = new NoiseMeterController();
    meter.addImpulse(Number.NaN);
    meter.addImpulse(-5);
    expect(meter.level).toBe(0);
    meter.addImpulse(50);
    meter.update(450);
    expect(meter.ripples[0]).toMatchObject({ age: 0.5, strength: 0.5, isOwn: true });
  });
});

it('muffles sounds from other storeys and inside tunnels to between 600 and 1200 Hz', () => {
  const open = { storey: 3, isInTunnel: false } as const;
  const tunnel = { storey: 3, isInTunnel: true } as const;
  expect(occlusionCutoff(3, open)).toBe(20_000);
  for (const cutoff of [occlusionCutoff(4, open), occlusionCutoff(1, open), occlusionCutoff(3, tunnel), occlusionCutoff(5, tunnel)]) {
    expect(cutoff).toBeGreaterThanOrEqual(600);
    expect(cutoff).toBeLessThanOrEqual(1200);
  }
  expect(occlusionCutoff(1, open)).toBeLessThan(occlusionCutoff(2, open));
});
