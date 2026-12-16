import { describe, expect, it } from 'vitest';
import {
  CASTLE_DATA, STOREYS, areActiveStoreysConnected, storeyFloorY, type Storey, type StoreyPair,
} from '@dada-mistri/shared';
import { Rng } from '../src/util/rng.js';
import { STAIR_SHIFT_MS, STAIR_WARNING_MS, StairScheduler } from '../src/world/StairScheduler.js';
import { LOCKDOWN_ORDER } from '../src/modes/SurvivalModeController.js';
import { eventsOf, makeLoop, makeMatch, steps, walk, YAW } from './helpers.js';

const layout = (connections: ReadonlyMap<string, StoreyPair | null>): string => JSON.stringify([...connections]);

/** Jumps from one scheduler event to the next instead of ticking through the quiet time. */
function runShifts(locksFor: (rng: Rng, shift: number) => Storey[], count: number, seed = 5): { shifts: number; moved: number } {
  const { match } = makeMatch({ mode: 'survival' }, 1, seed);
  const rng = new Rng(seed);
  let shifts = 0;
  let moved = 0;
  let started = 0;
  const scheduler = new StairScheduler(match, () => { started += 1; });
  for (let attempt = 0; attempt < count; attempt += 1) {
    match.lockedStoreys = locksFor(rng, attempt);
    const wasConnected = areActiveStoreysConnected(match.stairConnections.values(), match.lockedStoreys);
    const before = layout(match.stairConnections);
    const startedBefore = started;
    match.nowMs = scheduler.nextShiftAtMs - STAIR_WARNING_MS;
    scheduler.tick(); // Announce, or give up and reschedule.
    match.nowMs += STAIR_WARNING_MS;
    scheduler.tick(); // Commit.
    if (started > startedBefore) {
      // Safe while the flights are moving as well as afterwards.
      expect(areActiveStoreysConnected(match.stairConnections.values(), match.lockedStoreys)).toBe(true);
      match.nowMs += STAIR_SHIFT_MS;
      scheduler.tick();
      expect(areActiveStoreysConnected(match.stairConnections.values(), match.lockedStoreys)).toBe(true);
      expect([...match.stairConnections.values()]).not.toContain(null);
      shifts += 1;
      if (layout(match.stairConnections) !== before) moved += 1;
    } else {
      expect(layout(match.stairConnections)).toBe(before);
    }
    if (wasConnected) expect(areActiveStoreysConnected(match.stairConnections.values(), match.lockedStoreys)).toBe(true);
  }
  return { shifts, moved };
}

describe('INV-09 anti-softlock', () => {
  it('keeps all five storeys connected through 1,000 shifts', () => {
    expect(runShifts(() => [], 1000)).toEqual({ shifts: 1000, moved: 1000 });
  });

  it('keeps the open storeys connected through 1,000 shifts with a lockdown closing in', () => {
    const stage = (shift: number): number => Math.floor(shift / 250);
    const { shifts } = runShifts((_, shift) => LOCKDOWN_ORDER.slice(0, stage(shift)), 1000);
    // With only storeys 2 and 3 left, the shafts settle on that flight and stop for good.
    expect(shifts).toBeGreaterThan(750);
  });

  it('never commits a disconnected layout for 1,000 arbitrary sets of locked storeys', () => {
    const { shifts } = runShifts((rng) => STOREYS.filter(() => rng.next() < 0.3), 1000);
    // Most random sets split the castle, in which case nothing may move at all.
    expect(shifts).toBeGreaterThan(0);
  });

  it('drops an announced shift when a storey is locked before it starts', () => {
    const { match } = makeMatch({ mode: 'survival' });
    const scheduler = new StairScheduler(match);
    const before = layout(match.stairConnections);
    match.nowMs = scheduler.nextShiftAtMs - STAIR_WARNING_MS;
    scheduler.tick();
    expect(scheduler.getStates().some(({ phase }) => phase === 'warning')).toBe(true);
    match.lockedStoreys = [3]; // Splits the castle, so nothing can be valid any more.
    match.nowMs += STAIR_WARNING_MS;
    scheduler.tick();
    expect(scheduler.getStates().every(({ phase }) => phase === 'idle')).toBe(true);
    expect(layout(match.stairConnections)).toBe(before);
  });
});

describe('timing', () => {
  it.each([
    ['escape', 'normal', 45_000, 90_000], ['survival', 'normal', 25_000, 40_000],
    ['escape', 'fast', 27_000, 54_000], ['survival', 'fast', 15_000, 24_000],
  ] as const)('%s at %s pace shifts every %i to %i ms', (mode, stairShiftPace, min, max) => {
    for (let seed = 0; seed < 50; seed += 1) {
      const { match } = makeMatch({ mode, stairShiftPace }, 1, seed);
      const wait = new StairScheduler(match).nextShiftAtMs - match.nowMs;
      expect(wait).toBeGreaterThanOrEqual(min);
      expect(wait).toBeLessThan(max);
    }
  });

  it('warns 6 s ahead and moves for 4 s', () => {
    const { loop, match, sent } = makeLoop({ mode: 'escape' });
    while (eventsOf(sent, 'stair_warning').length === 0) loop.step();
    const [warning] = eventsOf(sent, 'stair_warning');
    expect(warning!.countdownMs).toBe(6000);
    const moving = () => loop.stairs.getStates().filter(({ phase }) => phase === 'shifting');
    const warnedAt = match.nowMs;
    while (moving().length === 0) loop.step();
    expect(match.nowMs - warnedAt).toBe(6000);
    expect(moving().map(({ id }) => id)).toEqual(warning!.shaftIds);
    expect(moving().every(({ connection, nextConnection }) => connection === null && nextConnection !== null)).toBe(true);
    const shiftedAt = match.nowMs;
    while (moving().length > 0) loop.step();
    expect(match.nowMs - shiftedAt).toBe(4000);
  });
});

it('carries a player on the stairs to the new flight, even while they walk', () => {
  let carried = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const { loop, match, sent, player } = makeLoop({ mode: 'escape' }, 1, { seed });
    while (eventsOf(sent, 'stair_warning').length === 0) loop.step();
    const [shaftId] = eventsOf(sent, 'stair_warning')[0]!.shaftIds;
    const shaft = CASTLE_DATA.stairShafts.find(({ id }) => id === shaftId)!;
    const before = match.stairConnections.get(shaft.id)!;
    const rider = player(1);
    const middleX = (shaft.aabb.min[0] + shaft.aabb.max[0]) / 2;
    const middleZ = (shaft.aabb.min[2] + shaft.aabb.max[2]) / 2;
    match.placePlayer(rider, [middleX, storeyFloorY(before[0]) + 2, middleZ]);
    while (match.stairConnections.get(shaft.id) !== null) loop.step();
    walk(loop, rider, 500, { yaw: shaft.axis === 'x' ? YAW.plusX : YAW.plusZ }); // Uphill.
    while (match.stairConnections.get(shaft.id) === null) loop.step();
    steps(loop, 200);
    const after = match.stairConnections.get(shaft.id)!;
    const axis = shaft.axis === 'x' ? 0 : 2;
    const share = (rider.state[shaft.axis] - shaft.aabb.min[axis]) / (shaft.aabb.max[axis] - shaft.aabb.min[axis]);
    expect(share).toBeGreaterThan(0.6);
    expect(rider.state.y).toBeCloseTo(storeyFloorY(after[0]) + share * 4, 3);
    carried += Math.abs(after[0] - before[0]);
  }
  expect(carried).toBeGreaterThan(0);
});
