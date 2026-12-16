import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { describe, expect, it, vi } from 'vitest';
import { SpatialAudioEngine } from '../src/audio/SpatialAudioEngine.js';
import { SnapshotInterpolator } from '../src/net/SnapshotInterpolator.js';
import { MAX_LIGHTS, resolveQualityProfile } from '../src/render/SceneManager.js';
import { StoreyCulling } from '../src/render/StoreyCulling.js';
import { StairAnimator } from '../src/world/StairAnimator.js';
import { roomState, stairs } from './helpers.js';

describe('render quality', () => {
  it('limits mobile fill rate, shadows, lights and fog without affecting desktop', () => {
    expect(resolveQualityProfile('auto', true, 3)).toEqual({
      isLow: true, antialias: false, hardwareScalingLevel: 1, shadowSize: 512,
      pcf: false, sconceCount: 2, maxLights: 5, fogPlanes: 6,
    });
    expect(resolveQualityProfile('auto', false, 2)).toEqual({
      isLow: false, antialias: true, hardwareScalingLevel: 1 / 1.5, shadowSize: 1024,
      pcf: true, sconceCount: 3, maxLights: MAX_LIGHTS, fogPlanes: 12,
    });
  });

  it('honors explicit overrides and falls back to a pixel ratio of one', () => {
    expect(resolveQualityProfile('high', true, 1.25)).toEqual(resolveQualityProfile('auto', false, 1.25));
    expect(resolveQualityProfile('low', false, 0)).toEqual(resolveQualityProfile('auto', true, 1));
  });
});

it('reuses static props and matches reordered moving props without mutating previous samples', () => {
  const buffer = new SnapshotInterpolator(0);
  const fixed = { id: 'a', size: 'small', storey: 1, x: 0, y: 0, z: 0, yaw: 0, toppled: false } as const;
  const moved = { ...fixed, id: 'b', x: 2 };
  const toppled = { ...fixed, toppled: true };
  buffer.push(0, 0, roomState({ props: [fixed, { ...moved, x: 0 }] }), 0);
  buffer.push(1, 50, roomState({ props: [moved, toppled] }), 50);
  const first = buffer.sample(25)!;
  expect(first.props[1]).toBe(toppled);
  expect(buffer.sample(40)!.props[0]!.x).toBeCloseTo(1.6);
  expect(first.props[0]!.x).toBe(1);
  expect(moved.x).toBe(2);
});

it.each(['suspended', 'interrupted', 'running', 'closed'])('unlocks an audio context in state %s', (state) => {
  const audio = new SpatialAudioEngine();
  const resume = vi.fn(async () => {});
  audio.context = { state, resume } as unknown as AudioContext;
  audio.unlock();
  expect(resume).toHaveBeenCalledTimes(state === 'suspended' || state === 'interrupted' ? 1 : 0);
});

it('reuses the active stair list and covers both landings only during a shift', () => {
  const culling = new StoreyCulling();
  culling.update(5);
  const setEnabled = vi.fn();
  const node = { position: { y: 0 }, rotation: { y: 0 }, setEnabled } as unknown as TransformNode;
  const shaft = { ...stairs()[0]!, connection: [1, 2] as const };
  const animator = new StairAnimator(new Map([[shaft.id, node]]), culling);
  const active = animator.active;
  animator.update([shaft], 0);
  animator.update([{ ...shaft }], 10);
  expect(setEnabled).toHaveBeenCalledTimes(1);
  expect(setEnabled).toHaveBeenLastCalledWith(false);
  animator.update([{ ...shaft, connection: null, nextConnection: [4, 5], phase: 'shifting', progress: 0.5 }], 20);
  expect(setEnabled).toHaveBeenLastCalledWith(true);
  expect(active[0]!.isShifting).toBe(true);
  expect(node.position.y).toBe(6);
  animator.update([shaft], 30);
  expect(setEnabled).toHaveBeenLastCalledWith(false);
  expect(animator.active).toBe(active);
  expect(active.length).toBe(0);
});
