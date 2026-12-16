import { describe, expect, it } from 'vitest';
import {
  CASTLE_DATA, aabbCenter, aabbContains, aabbsOverlap, findDoorways, storeyFloorY, type Vec3,
} from '@dada-mistri/shared';
import { DadaMistriAI, TELEGRAPH_MS, type CatchRules } from '../src/ai/DadaMistriAI.js';
import { WallPhasePlanner } from '../src/ai/WallPhasePlanner.js';
import { isFree, type Match, type MatchPlayer } from '../src/engine/Match.js';
import { segmentHitsAabb } from '../src/util/geometry.js';
import { makeLoop, makeMatch, roomCenter, steps, walk, YAW } from './helpers.js';

interface Setup { match: Match; ai: DadaMistriAI; caught: MatchPlayer[]; target: MatchPlayer; tick: (ms?: number) => void }

/** Dada Mistri alone with one player, without any mode rules. */
function setUp(position: Vec3, roomId: string, seed = 1): Setup {
  const { match } = makeMatch({}, 1, seed);
  const caught: MatchPlayer[] = [];
  const rules: CatchRules = {
    aiModifiers: () => ({ hearing: 1, speed: 1, phaseCooldown: 1, patrolRoomIds: [] }),
    canCatch: isFree,
    onPlayerCaught: (player) => caught.push(player),
  };
  const ai = new DadaMistriAI(match, rules, { position, roomId });
  const tick = (ms = 50): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      match.nowMs += 50;
      match.noise.aggregate();
      ai.tick();
    }
  };
  return { match, ai, caught, target: match.players.get('p1')!, tick };
}

const COURTYARD = 'room_1_courtyard';
const ALCOVE = 'room_1_alcove';
const FOYER = 'room_1_foyer';

describe('sight', () => {
  // He stands in the courtyard looking along +X (yaw 90 degrees).
  const spot = (offset: [x: number, z: number], prepare: (player: MatchPlayer) => void = () => {}) => {
    const setup = setUp([-2, 0, 8], COURTYARD);
    setup.ai.state.yaw = YAW.plusX;
    setup.match.placePlayer(setup.target, [-2 + offset[0], 0, 8 + offset[1]]);
    prepare(setup.target);
    setup.tick();
    return setup.ai.state.aiState;
  };

  it('reaches 3 m', () => {
    expect(spot([2.9, 0])).toBe('chase');
    expect(spot([3.1, 0])).toBe('patrol');
  });

  it('covers a 70 degree cone', () => {
    const at = (degrees: number): [number, number] => [2.5 * Math.cos(degrees * Math.PI / 180), 2.5 * Math.sin(degrees * Math.PI / 180)];
    expect(spot(at(33))).toBe('chase');
    expect(spot(at(-33))).toBe('chase');
    expect(spot(at(37))).toBe('patrol');
    expect(spot([-2.5, 0])).toBe('patrol');
  });

  it('misses a crouched player who keeps still, unless their flashlight is on', () => {
    const crouch = (player: MatchPlayer) => { player.state.posture = 'crouch'; };
    expect(spot([2, 0], crouch)).toBe('patrol');
    expect(spot([2, 0], (player) => { crouch(player); player.flashlight = true; })).toBe('chase');
    expect(spot([2, 0], (player) => { crouch(player); player.speed = 1; })).toBe('chase');
  });

  it('is blocked by walls', () => {
    const setup = setUp([-6.8, 0, 10], ALCOVE);
    setup.ai.state.yaw = YAW.plusX;
    setup.match.placePlayer(setup.target, [-5, 0, 10]);
    setup.tick();
    expect(setup.ai.state.aiState).toBe('patrol');
  });

  it('touch beats hiding and facing away', () => {
    const { ai, match, target, caught, tick } = setUp([-2, 0, 8], COURTYARD);
    ai.state.yaw = YAW.plusX;
    match.placePlayer(target, [-2.85, 0, 8]);
    target.state.posture = 'crouch';
    tick();
    expect(caught).toEqual([target]);
  });

  it('never catches through a wall', () => {
    const { match, target, caught, tick, ai } = setUp([-6.4, 0, 10], ALCOVE);
    match.placePlayer(target, [-5.6, 0, 10]);
    ai.state.yaw = YAW.plusX;
    tick();
    expect(caught).toEqual([]);
  });
});

describe('hearing', () => {
  it('walks to a soft noise and then goes back to patrolling', () => {
    const { match, ai, target, tick } = setUp([-3, 0, 8], COURTYARD);
    match.placePlayer(target, [17, 16, 13]);
    match.noise.emit({ kind: 'furniture_bump', at: { x: 3, y: 0, z: 12 } });
    tick();
    expect(ai.state.aiState).toBe('investigate');
    expect(ai.goalRoomId).toBe(COURTYARD);
    tick(3500);
    expect(ai.state.x).toBeCloseTo(3);
    expect(ai.state.z).toBeCloseTo(12);
    tick(4000);
    expect(ai.state.aiState).toBe('patrol');
  });

  it('prefers the louder of two noises', () => {
    const { match, ai, tick } = setUp([0, 0, 8], COURTYARD);
    match.placePlayer(match.players.get('p1')!, [17, 16, 13]);
    match.noise.emit({ kind: 'footstep', at: { x: -3, y: 0, z: 8 } });
    match.noise.emit({ kind: 'thrown_sabotage', at: { x: -3, y: 0, z: 0 } });
    tick();
    expect(ai.goalRoomId).toBe(FOYER);
  });

  it('takes the stairs to a loud noise on another storey', () => {
    const { match, ai, tick, target } = setUp([0, 0, 0], FOYER);
    match.placePlayer(target, [17, 16, 13]);
    const [x, y, z] = roomCenter('room_2_dining');
    match.noise.emit({ kind: 'puzzle_alarm', at: { x, y, z } });
    tick(12_000);
    expect(ai.state.storey).toBe(2);
    expect(ai.currentRoomId).toBe('room_2_dining');
  });
});

describe('INV-05 wall phasing', () => {
  it('telegraphs for 1.5 to 2.5 s, then comes out in the target room', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const { match, ai, tick, target } = setUp([-9, 0, 0], FOYER, seed);
      match.placePlayer(target, [17, 16, 13]);
      const [x, y, z] = roomCenter(ALCOVE);
      match.noise.emit({ kind: 'thrown_sabotage', at: { x, y, z } });
      tick(3000); // The first phase is held back briefly, so keep the noise going.
      match.noise.emit({ kind: 'thrown_sabotage', at: { x, y, z } });
      let guard = 0;
      while (ai.state.aiState !== 'wall_telegraph' && guard++ < 400) tick();
      if (ai.state.aiState !== 'wall_telegraph') continue; // He had already walked round.
      const started = match.nowMs;
      expect(ai.state.phaseTelegraph).toMatchObject({ progress: 0 });
      const link = match.castle.wallPhaseLinks.find(({ wallId }) => wallId === ai.state.phaseTelegraph!.wallId)!;
      expect(link).toBeDefined();
      const { exitRoomId } = ai.state.phaseTelegraph!;
      const from = ai.currentRoomId;
      let progress = 0;
      while (ai.state.aiState === 'wall_telegraph') {
        tick();
        expect(ai.currentRoomId).toBe(from);
        expect(ai.state.phaseTelegraph!.progress).toBeGreaterThan(progress);
        progress = ai.state.phaseTelegraph!.progress;
      }
      expect(progress).toBe(1);
      expect(ai.state.aiState).toBe('wall_phase');
      const length = match.nowMs - started;
      expect(length).toBeGreaterThanOrEqual(TELEGRAPH_MS[0]);
      expect(length).toBeLessThanOrEqual(TELEGRAPH_MS[1] + 50);
      while (ai.state.aiState === 'wall_phase') tick();
      expect(['investigate', 'chase']).toContain(ai.state.aiState);
      expect(ai.state.phaseTelegraph).toBeNull();
      expect(ai.currentRoomId).toBe(exitRoomId);
      return;
    }
    throw new Error('He never went through a wall');
  });

  it('only offers routes that end in a room, clear of every tunnel', () => {
    const planner = new WallPhasePlanner(CASTLE_DATA);
    for (const link of CASTLE_DATA.wallPhaseLinks) {
      const route = planner.route(link)!;
      const room = CASTLE_DATA.rooms.find(({ id }) => id === link.toRoomId)!;
      expect(aabbContains(room.aabb, route.exit)).toBe(true);
      expect(CASTLE_DATA.tunnels.some(({ aabb }) => aabbContains(aabb, route.exit, 0.3))).toBe(false);
      expect(CASTLE_DATA.tunnels.some(({ aabb }) => segmentHitsAabb(route.entry, route.exit, aabb) !== null)).toBe(false);
    }
  });

  it('refuses tunnels as a target, even if the castle data contained such a link', () => {
    const [tunnel] = CASTLE_DATA.tunnels;
    const bad = { ...CASTLE_DATA.wallPhaseLinks[0]!, id: 'wall_phase_bad', toRoomId: tunnel!.id };
    const castle = { ...CASTLE_DATA, wallPhaseLinks: [bad, ...CASTLE_DATA.wallPhaseLinks] };
    const planner = new WallPhasePlanner(castle);
    const { match } = makeMatch();
    expect(planner.findLink(bad.fromRoomId, tunnel!.id)).toBeNull();
    expect(planner.route(bad)).toBeNull();
    expect(planner.relocation(tunnel!.id, [0, 0, 0])).toBeNull();
    for (const { id } of castle.rooms) expect(planner.findRoute(match.navGraph('dada'), id, tunnel!.id, true)).toBeNull();
    expect([...match.navGraph('dada').keys()].some((id) => id.startsWith('tunnel_'))).toBe(false);
  });

  it('stays out of tunnels for an hour of noise from inside them', () => {
    const { match, ai, tick, target } = setUp([0, 0, 0], FOYER, 3);
    match.placePlayer(target, [17, 16, 13]);
    const body = (): { min: Vec3; max: Vec3 } => {
      const { x, y, z } = ai.state;
      return { min: [x - 0.05, y, z - 0.05], max: [x + 0.05, y + 1.8, z + 0.05] };
    };
    const states = new Set<string>();
    for (let second = 0; second < 3600; second += 1) {
      if (second % 5 === 0) {
        const tunnel = match.rng.pick(CASTLE_DATA.tunnels);
        const [x, z] = [(tunnel.aabb.min[0] + tunnel.aabb.max[0]) / 2, (tunnel.aabb.min[2] + tunnel.aabb.max[2]) / 2];
        match.noise.emit({ kind: 'cough', at: { x, y: tunnel.aabb.min[1], z }, loudness: 100 });
      }
      for (let step = 0; step < 20; step += 1) {
        tick();
        states.add(ai.state.aiState);
        expect(CASTLE_DATA.tunnels.some(({ aabb }) => aabbsOverlap(aabb, body()))).toBe(false);
        expect(ai.goalRoomId ?? 'room_').toMatch(/^room_/);
        expect(ai.currentRoomId).toMatch(/^room_/);
      }
    }
    expect([...states].sort()).toEqual(['investigate', 'patrol', 'wall_phase', 'wall_telegraph']);
  });
});

describe('walking', () => {
  it('gets through every open doorway, at his slowest', () => {
    const doorways = findDoorways(CASTLE_DATA).filter(({ doorId }) => doorId === null);
    expect(doorways.length).toBeGreaterThan(10);
    for (const { roomA, roomB, position: [x, y, z] } of doorways) {
      const alongX = CASTLE_DATA.rooms.find(({ id }) => id === roomA)!.aabb.max[0] < x;
      const spot = (offset: number): Vec3 => (alongX ? [x + offset, y, z] : [x, y, z + offset]);
      for (const [from, to, side] of [[roomA, roomB, -1], [roomB, roomA, 1]] as const) {
        const { match, ai, target, tick } = setUp(spot(side * 1.5), from);
        match.placePlayer(target, y === 0 ? [17, 16, 13] : [17, 0, -13]);
        const [goalX, , goalZ] = spot(side * -1.5);
        // On foot only. Where two doorways join the same rooms, he may take the other one.
        Object.assign(ai, { goal: { roomId: to, x: goalX, z: goalZ }, phaseReadyAtMs: Infinity });
        const isThere = (): boolean => Math.hypot(ai.state.x - goalX, ai.state.z - goalZ) < 0.1;
        for (let step = 0; step < 600 && !isThere(); step += 1) tick();
        expect(isThere(), `${from} to ${to}`).toBe(true);
        expect(ai.currentRoomId).toBe(to);
      }
    }
  });

  // Tunnel mouths stick out into the rooms, so the straight line along a wall leads through them.
  const pastMouths = CASTLE_DATA.tunnels.flatMap((tunnel) => tunnel.connects.map((roomId): [string, string] => [tunnel.id, roomId]));
  const besideMouth = (tunnelId: string, roomId: string) => {
    const tunnel = CASTLE_DATA.tunnels.find(({ id }) => id === tunnelId)!;
    const room = CASTLE_DATA.rooms.find(({ id }) => id === roomId)!;
    const { min, max } = tunnel.aabb;
    const isWest = aabbCenter(room.aabb)[0] < aabbCenter(tunnel.aabb)[0];
    const x = isWest ? room.aabb.max[0] - 0.4 : room.aabb.min[0] + 0.4;
    const isInside = ({ x: atX, y, z }: { x: number; y: number; z: number }): boolean =>
      aabbsOverlap(tunnel.aabb, { min: [atX - 0.3, y, z - 0.3], max: [atX + 0.3, y + 1.8, z + 0.3] });
    return { near: [x, min[1], min[2] - 0.8] as Vec3, far: [x, min[1], max[2] + 0.8] as Vec3, isInside };
  };

  it.each(pastMouths)('INV-05: walks around %s in %s', (tunnelId, roomId) => {
    const { near, far, isInside } = besideMouth(tunnelId, roomId);
    const { match, ai, target, tick } = setUp(near, roomId);
    match.placePlayer(target, [17, near[1] === 0 ? 16 : 0, -13]);
    match.noise.emit({ kind: 'furniture_bump', at: { x: far[0], y: far[1], z: far[2] }, loudness: 70 });
    for (let step = 0; step < 60; step += 1) {
      tick();
      expect(isInside(ai.state)).toBe(false);
    }
    expect(ai.state.x).toBeCloseTo(far[0]);
    expect(ai.state.z).toBeCloseTo(far[2]);
  });

  it.each(pastMouths)('INV-05: chases around %s in %s', (tunnelId, roomId) => {
    const { near, far, isInside } = besideMouth(tunnelId, roomId);
    const { match, ai, target, caught, tick } = setUp(near, roomId);
    ai.state.yaw = YAW.minusZ;
    match.placePlayer(target, [near[0], near[1], near[2] - 1.2]);
    tick();
    expect(ai.state.aiState).toBe('chase');
    match.placePlayer(target, far);
    for (let step = 0; step < 40 && caught.length === 0; step += 1) {
      tick();
      expect(isInside(ai.state)).toBe(false);
    }
    expect(caught).toEqual([target]);
  });
});

describe('chase', () => {
  it('runs a walking player down and catches them', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape', catchRule: 'two_strikes' }, 1, { dada: true });
    match.placePlayer(player(1), [3, 0, 0]);
    Object.assign(loop.dada.state, { x: 0.5, y: 0, z: 0, yaw: YAW.plusX, storey: 1 });
    (loop.dada as unknown as { roomId: string }).roomId = FOYER;
    walk(loop, player(1), 2500, { yaw: YAW.plusX });
    let guard = 0;
    while (player(1).state.livesRemaining === 2 && guard++ < 200) loop.step();
    expect(player(1).state.livesRemaining).toBe(1);
  });

  it('INV-05/INV-06: gives up when the player crawls into a tunnel', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape' }, 1, { dada: true });
    // In the alcove, next to the mouth of the tunnel.
    const tunnel = CASTLE_DATA.tunnels.find(({ id }) => id === 'tunnel_1_crypt_bypass')!;
    const [mouthX, z] = [tunnel.aabb.min[0], aabbCenter(tunnel.aabb)[2]];
    match.placePlayer(player(1), [mouthX - 0.7, 0, z]);
    Object.assign(loop.dada.state, { x: mouthX - 3.5, y: 0, z, yaw: YAW.plusX, storey: 1 });
    (loop.dada as unknown as { roomId: string }).roomId = ALCOVE;
    walk(loop, player(1), 50, { yaw: YAW.plusX });
    expect(loop.dada.state.aiState).toBe('chase');
    walk(loop, player(1), 1500, { yaw: YAW.plusX });
    expect(player(1).tunnelId).toBe(tunnel.id);
    expect(player(1).state.posture).toBe('crawl');
    expect(loop.dada.state.aiState).not.toBe('chase');
    steps(loop, 10_000);
    expect(player(1).state.livesRemaining).toBe(2);
    expect(loop.dada.state.aiState).not.toBe('chase');
  });

  it('follows prey up the stairs', () => {
    const { match, ai, caught, target, tick } = setUp([1.3, 0, -9.5], FOYER);
    match.setStairConnections(new Map([...match.stairConnections, ['stair_shaft_central_south', [1, 2]]]));
    match.placePlayer(target, [1.3, 0.8, -6.8]);
    ai.state.yaw = YAW.plusZ;
    tick();
    expect(ai.state.aiState).toBe('chase');
    tick(1500);
    expect(caught).toContain(target);
    expect(ai.state.y).toBeGreaterThan(0.1);
  });

  it('loses a player who breaks the line of sight', () => {
    const { match, ai, target, tick } = setUp([-2, 0, 8], COURTYARD);
    ai.state.yaw = YAW.plusX;
    match.placePlayer(target, [0.5, 0, 8]);
    tick();
    expect(ai.state.aiState).toBe('chase');
    match.placePlayer(target, roomCenter('room_5_attic_west'));
    tick(2400);
    expect(ai.state.aiState).toBe('chase');
    tick(200);
    expect(ai.state.aiState).toBe('investigate');
  });
});

it('comes out of a wall on an open storey when fog has cut his own off', () => {
  const { match, ai, tick, target } = setUp([0, 16, 2], 'room_5_attic_west');
  match.placePlayer(target, [17, 0, -13]);
  match.lockedStoreys = [5];
  match.setStairConnections(new Map([
    ['stair_shaft_west_north', [1, 2]], ['stair_shaft_west_south', [3, 4]], ['stair_shaft_central_north', [2, 3]],
    ['stair_shaft_central_south', [3, 4]], ['stair_shaft_east_north', [2, 3]], ['stair_shaft_east_south', [1, 2]],
  ]));
  tick(40_000);
  expect(ai.state.storey).toBeLessThan(5);
  expect(ai.state.y).toBeCloseTo(storeyFloorY(ai.state.storey), 0);
});
