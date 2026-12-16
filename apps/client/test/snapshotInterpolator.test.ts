import type { DadaMistriState, FilteredRoomState } from '@dada-mistri/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { SnapshotInterpolator } from '../src/net/SnapshotInterpolator.js';
import { escapeMode, player, roomState, stairs } from './helpers.js';

const dada = (extra: Partial<DadaMistriState> = {}): DadaMistriState =>
  ({ x: 0, y: 0, z: 0, yaw: 0, storey: 1, aiState: 'patrol', phaseTelegraph: null, ...extra });

describe('SnapshotInterpolator', () => {
  /** The local clock runs this far ahead of the server's. */
  const OFFSET = 5000;
  let buffer: SnapshotInterpolator;
  const push = (tick: number, state: Partial<FilteredRoomState>): void =>
    buffer.push(tick, tick * 50, roomState(state), tick * 50 + OFFSET);
  /** Samples so that the playback position is at this server time. */
  const at = (serverTimeMs: number) => buffer.sample(serverTimeMs + 100 + OFFSET)!;
  beforeEach(() => {
    buffer = new SnapshotInterpolator();
  });

  it('has nothing to show before the first snapshot', () => {
    expect(buffer.sample(0)).toBeNull();
    expect(buffer.latest).toBeNull();
  });

  it('plays back 100 ms in the past and blends the two snapshots around that moment', () => {
    [0, 1, 2, 3].forEach((tick) => push(tick, { players: [player({ x: tick, pitch: tick / 10 })] }));
    expect(at(25).players[0]!.x).toBeCloseTo(0.5);
    expect(at(75).players[0]!.x).toBeCloseTo(1.5);
    expect(at(75).players[0]!.pitch).toBeCloseTo(0.15);
    expect(at(100).players[0]!.x).toBeCloseTo(2);
    expect(buffer.latest!.players[0]!.x).toBe(3);
  });

  it('turns the short way round', () => {
    push(0, { dada: dada({ yaw: 3 }) });
    push(1, { dada: dada({ yaw: -3 }) });
    const { yaw } = at(25).dada!;
    expect(Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw)))).toBeCloseTo(Math.PI, 5);
  });

  it('jumps instead of sliding through the castle after a teleport', () => {
    push(0, { players: [player()] });
    push(1, { players: [player({ x: 15, y: 8, storey: 3 })] });
    expect(at(25).players[0]!.x).toBe(0);
    expect(at(50).players[0]!.x).toBe(15);
  });

  it('follows late snapshots only a little beyond the last one', () => {
    push(0, { players: [player({ x: 0 })] });
    push(1, { players: [player({ x: 1 })] });
    expect(at(100).players[0]!.x).toBeCloseTo(2);
    expect(at(5000).players[0]!.x).toBeCloseTo(3);
  });

  it('blends items, stairs and the bridge, and drops whatever is gone', () => {
    const item = { entityId: 'throw_brick#1', kind: 'throw_brick', isHeavyCargo: false, storey: 1, y: 0, z: 0 } as const;
    const moving = (progress: number) => stairs().map((shaft, index) =>
      (index === 0 ? { ...shaft, phase: 'shifting' as const, connection: null, nextConnection: [2, 3] as const, progress } : shaft));
    push(0, { items: [{ ...item, x: 0 }, { ...item, entityId: 'gone', x: 0 }], stairs: moving(0.2), mode: escapeMode({ bridgeProgress: 10 }) });
    push(1, { items: [{ ...item, x: 1 }], stairs: moving(0.4), mode: escapeMode({ bridgeProgress: 20 }) });
    const sample = at(25);
    expect(sample.items).toEqual([{ ...item, x: 0.5 }]);
    expect(sample.stairs[0]!.progress).toBeCloseTo(0.3);
    expect(sample.bridgeProgress).toBeCloseTo(15);
  });

  it('keeps the buffer small and knows the server clock', () => {
    for (let tick = 0; tick < 200; tick += 1) push(tick, {});
    expect(buffer.size).toBeLessThanOrEqual(40);
    at(199 * 50);
    expect(buffer.size).toBe(2);
    expect(buffer.serverNow(199 * 50 + OFFSET)).toBeCloseTo(199 * 50);
  });

  it('does not let one delayed snapshot shake the clock', () => {
    for (let tick = 0; tick < 20; tick += 1) push(tick, {});
    buffer.push(20, 1000, roomState(), 1000 + OFFSET + 200);
    expect(Math.abs(buffer.serverNow(1000 + OFFSET) - 1000)).toBeLessThan(5);
  });

  it('starts afresh when a new match begins', () => {
    push(500, { players: [player({ x: 9 })] });
    push(1, { players: [player({ x: 1 })] });
    expect(buffer.size).toBe(1);
    expect(at(50).players[0]!.x).toBe(1);
  });
});
