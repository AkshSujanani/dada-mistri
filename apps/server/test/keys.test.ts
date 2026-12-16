import { describe, expect, it } from 'vitest';
import { CASTLE_DATA, type KeyId } from '@dada-mistri/shared';
import { KEY_GLIMPSE_RADIUS, KeyFlightScheduler, sampleCatmullRom } from '../src/world/KeyFlightScheduler.js';
import { act, eventsOf, makeLoop, makeMatch, pickup, steps } from './helpers.js';

function makeKeys(seed = 1) {
  const context = makeMatch({ mode: 'escape' }, 2, seed);
  const { match } = context;
  const keys = new KeyFlightScheduler(match);
  match.onKeyDropped = (id, player) => keys.drop(id, player);
  const launches: Array<[second: number, id: KeyId]> = [];
  const run = (seconds: number, onTick = () => {}): void => {
    for (let tick = 0; tick < seconds * 20; tick += 1) {
      const before = { key_1: keys.keys.key_1.status, key_2: keys.keys.key_2.status };
      match.nowMs += 50;
      keys.tick();
      for (const id of ['key_1', 'key_2'] as const) {
        if (before[id] !== 'flying' && keys.keys[id].status === 'flying') {
          launches.push([(match.nowMs - match.startedAtMs) / 1000, id]);
        }
      }
      onTick();
    }
  };
  return { ...context, keys, launches, run, one: match.players.get('p1')!, two: match.players.get('p2')! };
}

describe('hiding and flying', () => {
  it('starts with both keys hidden in different rooms', () => {
    for (let seed = 0; seed < 100; seed += 1) {
      const { key_1, key_2 } = makeKeys(seed).keys.keys;
      expect([key_1.status, key_2.status]).toEqual(['hidden', 'hidden']);
      expect(key_1.roomId).not.toBe(key_2.roomId);
    }
  });

  it('alternates every 120 s', () => {
    const { launches, run } = makeKeys();
    run(610);
    expect(launches).toEqual([[120, 'key_1'], [240, 'key_2'], [360, 'key_1'], [480, 'key_2'], [600, 'key_1']]);
  });

  it('flies the remaining key every 120 s while the other one is held', () => {
    const { keys, launches, run, one } = makeKeys();
    expect(keys.pickUp('key_1', one)).toBe(true);
    run(370);
    expect(launches).toEqual([[120, 'key_2'], [240, 'key_2'], [360, 'key_2']]);
  });

  it('INV-07: cannot be picked up for the whole 8 to 12 s flight', () => {
    for (let seed = 0; seed < 20; seed += 1) {
      const { match, keys, run, one } = makeKeys(seed);
      const origin = keys.keys.key_1.roomId;
      let flightMs = 0;
      run(140, () => {
        const key = keys.keys.key_1;
        if (key.status !== 'flying') return;
        flightMs += 50;
        match.placePlayer(one, [key.x, key.y, key.z]);
        expect(key.canPickup).toBe(false);
        expect(keys.pickUp('key_1', one)).toBe(false);
        expect(key.status).toBe('flying');
      });
      expect(flightMs).toBeGreaterThanOrEqual(8000);
      expect(flightMs).toBeLessThanOrEqual(12_050);
      const landed = keys.keys.key_1;
      expect(landed).toMatchObject({ status: 'hidden', canPickup: true });
      expect(landed.roomId).not.toBe(origin);
      expect(CASTLE_DATA.spawns.keys.map(({ roomId }) => roomId)).toContain(landed.roomId);
    }
  });

  it('INV-07: ignores an interact message for a flying key, and accepts it once it has landed', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
    const key = () => {
      const state = loop.mode.getState();
      if (state.mode !== 'escape') throw new Error('wrong mode');
      return state.keys.key_1;
    };
    while (key().status !== 'flying') loop.step();
    steps(loop, 2000);
    while (key().status === 'flying') {
      match.placePlayer(player(1), [key().x, key().y, key().z]);
      const wasFlying = key().status === 'flying';
      act(loop, player(1), pickup('key_1'));
      if (wasFlying) expect(player(1).state.heldItem).toBeNull();
    }
    match.placePlayer(player(1), [key().x, key().y, key().z]);
    act(loop, player(1), pickup('key_1'));
    expect(player(1).state.heldItem?.kind).toBe('key_1');
    expect(key()).toMatchObject({ status: 'held', canPickup: false, holderId: 'p1' });
  });

  it('passes through every control point of the spline', () => {
    const controls = [[0, 0, 0], [4, 3, 1], [-2, 8, 5], [6, 4, -3]] as const;
    const points = sampleCatmullRom(controls, 30);
    controls.forEach((control, index) => control.forEach((value, axis) =>
      expect(points[index * 10]![axis]).toBeCloseTo(value)));
  });
});

describe('dropped keys', () => {
  it('waits 30 s where the holder stood, then flies on and rejoins the cycle', () => {
    const { match, keys, launches, run, one } = makeKeys();
    keys.pickUp('key_1', one);
    one.state.heldItem = { entityId: 'key_1', kind: 'key_1', isHeavyCargo: false };
    match.placePlayer(one, [5, 8, 2]);
    run(10);
    match.dropHeldItem(one); // What a disconnect or a catch does.
    expect(keys.keys.key_1).toMatchObject({ status: 'dropped', canPickup: true, holderId: null, x: 5, y: 8, z: 2, storey: 3 });
    run(29.9);
    expect(keys.keys.key_1.status).toBe('dropped');
    run(0.1);
    expect(keys.keys.key_1.status).toBe('flying');
    run(330);
    expect(launches).toEqual([[40, 'key_1'], [120, 'key_1'], [240, 'key_2'], [360, 'key_1']]);
  });

  it('can be picked up again during the grace period', () => {
    const { keys, launches, run, one, two } = makeKeys();
    keys.pickUp('key_2', one);
    keys.drop('key_2', one);
    run(20);
    expect(keys.pickUp('key_2', two)).toBe(true);
    run(60);
    expect(keys.keys.key_2).toMatchObject({ status: 'held', holderId: 'p2' });
    expect(launches).toEqual([]);
  });
});

it('shows glimpses only to players within 12 m, and never the landing spot', () => {
  let glimpses = 0;
  for (let seed = 0; seed < 25; seed += 1) {
    const { match, sent, keys, run, one, two } = makeKeys(seed);
    match.placePlayer(one, [17, 0, 13]);
    match.placePlayer(two, [-17, 16, -13]);
    const path: Array<[number, number, number]> = [];
    run(135, () => {
      const { status, x, y, z } = keys.keys.key_1;
      if (status === 'flying') path.push([x, y, z]);
    });
    const landing = keys.keys.key_1;
    for (const player of [one, two]) {
      const { x, y, z, id } = player.state;
      const near = ([px, py, pz]: [number, number, number]) => Math.hypot(px - x, py - y, pz - z) <= KEY_GLIMPSE_RADIUS;
      const received = eventsOf(sent.filter(({ audience }) => audience.includes(id)), 'key_glimpse');
      if (!path.some(near)) expect(received).toEqual([]);
      for (const { splinePoints, durationMs, keyId } of received) {
        glimpses += 1;
        expect(keyId).toBe('key_1');
        expect(durationMs).toBeGreaterThan(0);
        expect(splinePoints.length).toBeGreaterThan(1);
        expect(splinePoints.slice(1).every(near)).toBe(true);
        expect(splinePoints).not.toContainEqual([landing.x, landing.y, landing.z]);
      }
    }
  }
  expect(glimpses).toBeGreaterThan(5);
});
