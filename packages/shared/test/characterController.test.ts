import { describe, expect, it } from 'vitest';
import {
  CASTLE_BOUNDS, CASTLE_DATA, HEAVY_CARGO_KINDS, MOVE_SPEED, PLAYER_CAPSULE, TICK_MS, aabbCenter,
  createCollisionWorld, stairFlightEnds, stepCharacter,
  type CharacterBody, type CharacterInput, type CharacterStepResult, type CollisionWorld, type ItemKind, type ItemRef,
  type Storey, type StoreyPair,
} from '../src/index.js';

const item = (kind: ItemKind, isHeavyCargo = false): ItemRef => ({ entityId: `item-${kind}`, kind, isHeavyCargo });
const at = (x: number, y: number, z: number): CharacterBody => ({ x, y, z, posture: 'stand' });
const idle: CharacterInput = { moveX: 0, moveZ: 0, yaw: 0, sprint: false, crouch: false, heldItem: null };

// Yaw for walking forwards along each world axis.
const YAW = { plusX: Math.PI / 2, minusX: -Math.PI / 2, plusZ: 0, minusZ: Math.PI };
const walk = (yaw: number, extra: Partial<CharacterInput> = {}): CharacterInput => ({ ...idle, moveZ: 1, yaw, ...extra });

function run(
  body: CharacterBody, input: CharacterInput, ticks: number, world: CollisionWorld,
  onTick: (result: CharacterStepResult) => void = () => {},
): CharacterStepResult {
  let result = stepCharacter(body, input, 0, world);
  for (let tick = 0; tick < ticks; tick += 1) {
    result = stepCharacter(result, input, TICK_MS, world);
    onTick(result);
  }
  return result;
}

const noStairs = createCollisionWorld(CASTLE_DATA, { stairConnections: new Map() });
const { radius } = PLAYER_CAPSULE.stand;

describe('walking and sliding', () => {
  it('covers speed x time in the open and normalizes diagonal input', () => {
    const start = at(0, 0, 6);
    const forward = stepCharacter(start, walk(YAW.plusZ), TICK_MS, noStairs);
    expect(forward.z - start.z).toBeCloseTo(MOVE_SPEED.stand * 0.05);
    const diagonal = stepCharacter(start, walk(YAW.plusZ, { moveX: 1, sprint: true }), TICK_MS, noStairs);
    expect(Math.hypot(diagonal.x - start.x, diagonal.z - start.z)).toBeCloseTo(MOVE_SPEED.sprint * 0.05);
    // Right-handed world: facing +Z, strafing right goes towards -X.
    expect(diagonal.x).toBeLessThan(start.x);
  });

  it('slows down when crouching and when carrying heavy cargo', () => {
    const distance = (extra: Partial<CharacterInput>): number =>
      stepCharacter(at(0, 0, 6), walk(YAW.plusZ, extra), TICK_MS, noStairs).z - 6;
    expect(distance({ crouch: true })).toBeCloseTo(MOVE_SPEED.crouch * 0.05);
    expect(distance({ heldItem: item('bricks', true) }))
      .toBeCloseTo(MOVE_SPEED.stand * MOVE_SPEED.heavyCargoMultiplier * 0.05);
  });

  it('stops at a wall and keeps the movement along it', () => {
    const world: CollisionWorld = { solids: [{ min: [2, 0, -5], max: [2.4, 4, 5] }], tunnels: [], ramps: [], bounds: CASTLE_BOUNDS };
    const result = run(at(0, 0, 0), walk(Math.PI / 4), 20, world);
    expect(result.x).toBeCloseTo(2 - radius);
    expect(result.z).toBeCloseTo(MOVE_SPEED.stand * Math.SQRT1_2);
  });

  it('does not pass through a thin wall in one long step', () => {
    const world: CollisionWorld = { solids: [{ min: [0.6, 0, -5], max: [0.65, 4, 5] }], tunnels: [], ramps: [], bounds: CASTLE_BOUNDS };
    expect(stepCharacter(at(0, 0, 0), walk(YAW.plusX, { sprint: true }), 250, world).x).toBeCloseTo(0.6 - radius);
  });

  it('keeps players inside the footprint even without walls', () => {
    const world: CollisionWorld = { solids: [], tunnels: [], ramps: [], bounds: CASTLE_BOUNDS };
    const result = run(at(17, 0, 13), walk(Math.PI / 4, { sprint: true }), 40, world);
    expect([result.x, result.z]).toEqual([18 - radius, 14 - radius]);
  });

  it('never leaves a player inside a wall, whatever they do', () => {
    const world = createCollisionWorld(CASTLE_DATA, { stairConnections: new Map([['stair_shaft_central_north', [1, 2]]]) });
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const spawn of CASTLE_DATA.spawns.players) {
      let body: CharacterBody = at(...spawn.position);
      for (let turn = 0; turn < 25; turn += 1) {
        const input = walk(random() * Math.PI * 2, { sprint: random() < 0.5, crouch: random() < 0.2 });
        for (let tick = 0; tick < 12; tick += 1) {
          const result = stepCharacter(body, input, TICK_MS, world);
          const { height } = PLAYER_CAPSULE[result.posture];
          for (const { min, max } of world.solids) {
            if (result.y + height - 0.06 <= min[1] || result.y + 0.06 >= max[1]) continue;
            const dx = Math.max(min[0] - result.x, 0, result.x - max[0]);
            const dz = Math.max(min[2] - result.z, 0, result.z - max[2]);
            expect(Math.hypot(dx, dz)).toBeGreaterThan(radius - 1e-3);
          }
          body = result;
        }
      }
    }
  });

  it('is deterministic and treats non-finite input as zero', () => {
    const input = walk(1.234, { moveX: 0.3, sprint: true });
    expect(run(at(0, 0, 6), input, 50, noStairs)).toEqual(run(at(0, 0, 6), input, 50, noStairs));
    const broken = stepCharacter(at(0, 0, 6), { ...idle, moveX: NaN, moveZ: Infinity, yaw: NaN }, NaN, noStairs);
    expect(broken).toMatchObject({ x: 0, y: 0, z: 6 });
  });

  it('is stopped by a faucet door only while it is shut', () => {
    const open = createCollisionWorld(CASTLE_DATA, { stairConnections: new Map(), closedDoors: ['door_2'] });
    const [first, second] = CASTLE_DATA.doors.map(({ aabb }) => aabb);
    const start = at((first!.min[0] + first!.max[0]) / 2, 0, first!.min[2] - 1.5);
    expect(run(start, walk(YAW.plusZ), 40, noStairs).z).toBeCloseTo(first!.min[2] - radius);
    expect(run(start, walk(YAW.plusZ), 60, open).z).toBeCloseTo(second!.min[2] - radius);
  });
});

describe('crawl tunnels', () => {
  const tunnel = CASTLE_DATA.tunnels.find(({ id }) => id === 'tunnel_1_crypt_bypass')!;
  const [tunnelX, , tunnelZ] = aabbCenter(tunnel.aabb);
  const beforeMouth = at(tunnel.aabb.min[0] - 1, 0, tunnelZ);

  it('forces crawl inside, then stands up again on the far side', () => {
    const postures = new Set<string>();
    let insideTicks = 0;
    const result = run(beforeMouth, walk(YAW.plusX, { sprint: true }), 120, noStairs, (step) => {
      if (step.x > tunnel.aabb.min[0] && step.x < tunnel.aabb.max[0]) {
        insideTicks += 1;
        postures.add(step.posture);
        expect(step.tunnelId).toBe(tunnel.id);
      }
    });
    expect([...postures]).toEqual(['crawl']);
    // Its whole length at crawl speed, not at sprint speed.
    const length = tunnel.aabb.max[0] - tunnel.aabb.min[0];
    expect(insideTicks).toBeGreaterThan(length / (MOVE_SPEED.crawl * 0.05) - 2);
    expect(result.x).toBeGreaterThan(tunnel.aabb.max[0] + radius);
    expect(result).toMatchObject({ posture: 'stand', tunnelId: null });
  });

  it('lets light items through', () => {
    const result = run(beforeMouth, walk(YAW.plusX, { heldItem: item('mason_tools') }), 120, noStairs);
    expect(result.x).toBeGreaterThan(tunnel.aabb.max[0]);
  });

  it.each(HEAVY_CARGO_KINDS)('INV-06: blocks a player carrying %s at every tunnel mouth', (kind) => {
    for (const { id, aabb } of CASTLE_DATA.tunnels) {
      const y = aabb.min[1];
      const z = (aabb.min[2] + aabb.max[2]) / 2;
      for (const [start, yaw] of [[aabb.min[0] - 1, YAW.plusX], [aabb.max[0] + 1, YAW.minusX]] as const) {
        for (const sprint of [false, true]) {
          let blocked = false;
          const result = run(at(start, y, z), walk(yaw, { sprint, heldItem: item(kind, true) }), 100, noStairs, (step) => {
            expect(step.tunnelId).toBeNull();
            expect(step.posture).toBe('stand');
            blocked ||= step.blockedByHeavyCargo;
          });
          expect(blocked, id).toBe(true);
          expect(Math.abs(result.x - start)).toBeCloseTo(1 - radius);
        }
      }
    }
  });

  it('INV-06: goes by item kind even if the isHeavyCargo flag is wrong', () => {
    const result = run(beforeMouth, walk(YAW.plusX, { heldItem: item('cement', false) }), 100, noStairs);
    expect(result.x).toBeLessThan(tunnel.aabb.min[0]);
  });

  it('INV-06: pins a player who picks up heavy cargo inside a tunnel until they drop it', () => {
    const inside: CharacterBody = { x: tunnelX, y: 0, z: tunnelZ, posture: 'crawl' };
    const pinned = run(inside, walk(YAW.plusX, { heldItem: item('hose', true) }), 60, noStairs);
    expect(pinned).toMatchObject({ ...inside, blockedByHeavyCargo: true });
    expect(run(pinned, walk(YAW.plusX), 60, noStairs).x).toBeGreaterThan(tunnel.aabb.max[0]);
  });
});

describe('stairs', () => {
  const shaft = CASTLE_DATA.stairShafts.find(({ id }) => id === 'stair_shaft_central_south')!;
  const flight = (pair: StoreyPair): CollisionWorld =>
    createCollisionWorld(CASTLE_DATA, { stairConnections: new Map([[shaft.id, pair]]) });
  // This flight climbs along +Z.
  const [[x, , footZ], [, , headZ]] = stairFlightEnds(shaft, [1, 2]);
  const length = headZ - footZ;

  it.each<[Storey, Storey]>([[1, 2], [2, 3], [3, 4], [4, 5]])('walks up and back down from storey %i to %i', (lower, upper) => {
    const floor = (lower - 1) * 4;
    const top = run(at(x, floor, footZ - 1), walk(YAW.plusZ, { sprint: true }), 33, flight([lower, upper]));
    expect(top).toMatchObject({ y: floor + 4, storey: upper });
    expect(top.z).toBeGreaterThan(headZ);
    const bottom = run(top, walk(YAW.minusZ, { sprint: true }), 33, flight([lower, upper]));
    expect(bottom).toMatchObject({ y: floor, storey: lower });
    expect(bottom.z).toBeLessThan(footZ);
  });

  it('has solid floor where no flight is connected', () => {
    const result = run(at(x, 4, footZ - 1), walk(YAW.plusZ), 50, flight([3, 4]));
    expect(result.y).toBe(4);
    expect(result.z).toBeGreaterThan(headZ - 1);
  });

  it('blocks walking in underneath a flight', () => {
    const result = run(at(x, 0, headZ + 1), walk(YAW.minusZ), 80, flight([1, 2]));
    // A standing player fits only where the flight is at least 1.8 m up.
    expect(result.y).toBe(0);
    expect(result.z).toBeGreaterThan(footZ + length * (1.8 / 4) - 0.01);
    expect(result.z).toBeLessThan(headZ);
  });

  it('drops a player to the floor below when the flight is gone, and carries them while it moves', () => {
    const middle = (footZ + headZ) / 2;
    expect(run(at(x, 2, middle), idle, 10, noStairs).y).toBe(0);
    const carried = stepCharacter(at(x, 2, middle), { ...idle, platformDelta: [0.1, 0.05, -0.1] }, TICK_MS, noStairs);
    expect(carried.x).toBeCloseTo(x + 0.1);
    expect(carried.y).toBeCloseTo(2.05);
    expect(carried.z).toBeCloseTo(middle - 0.1);
  });
});
