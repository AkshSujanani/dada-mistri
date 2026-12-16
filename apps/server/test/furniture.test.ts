import { describe, expect, it } from 'vitest';
import { CASTLE_DATA, type NoiseKind } from '@dada-mistri/shared';
import { act, eventsOf, give, makeLoop, steps, use, walk, YAW, type Sent } from './helpers.js';

const noises = (sent: readonly Sent[], kind: NoiseKind) =>
  eventsOf(sent.filter(({ audience }) => audience === 'spectators'), 'noise_impulse').map(({ event }) => event).filter((event) => event.kind === kind);

const propAt = (id: string) => CASTLE_DATA.props.find((prop) => prop.id === id)!;
const STOOL = propAt('prop_small_stool_1_-9_-4');
const CABINET = propAt('prop_heavy_cabinet_1_-9_12');

/** Walks over the stool in the foyer, or into the cabinet in the alcove. */
function bump(prop: 'small' | 'heavy', extra: { sprint?: boolean; crouch?: boolean }) {
  const context = makeLoop({ mode: 'survival' }, 2);
  const { loop, match, player, sent } = context;
  const [x, , z] = (prop === 'small' ? STOOL : CABINET).position;
  match.placePlayer(player(1), [x - 1.4, 0, z]);
  walk(loop, player(1), extra.crouch ? 1200 : 500, { yaw: YAW.plusX, ...extra });
  return { ...context, bumps: noises(sent, 'furniture_bump') };
}

describe('bumping into furniture', () => {
  it('is louder the faster the player moves', () => {
    const walking = bump('small', {}).bumps;
    const sprinting = bump('small', { sprint: true }).bumps;
    expect(walking).toHaveLength(1);
    expect(walking[0]).toMatchObject({ loudness: 45, sourceId: STOOL.id, storey: 1 });
    expect(sprinting[0]!.loudness).toBeGreaterThan(45);
    expect(bump('heavy', {}).bumps[0]!.loudness).toBe(75);
  });

  it('is silent for small props and muffled for heavy ones when crouching', () => {
    expect(bump('small', { crouch: true }).bumps).toEqual([]);
    const [heavy] = bump('heavy', { crouch: true }).bumps;
    expect(heavy!.loudness).toBeLessThan(45);
  });

  it('makes sprinters stumble', () => {
    const { player, match } = bump('small', { sprint: true });
    expect(player(1).staggerUntilMs).toBeGreaterThan(match.startedAtMs);
  });

  it('has a cooldown per prop', () => {
    const { loop, player, sent } = bump('small', {});
    walk(loop, player(1), 400, { yaw: YAW.minusX });
    expect(noises(sent, 'furniture_bump')).toHaveLength(1);
    walk(loop, player(1), 1500, { yaw: YAW.minusX });
    walk(loop, player(1), 2000, { yaw: YAW.plusX });
    expect(noises(sent, 'furniture_bump').length).toBeGreaterThan(1);
  });
});

describe('kicking', () => {
  it('sends small props across the room with a full hand, and clatters at both ends', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    const [x, , z] = STOOL.position;
    match.placePlayer(player(1), [x - 1, 0, z]);
    give(match, player(1), 'throw_brick');
    player(1).state.yaw = YAW.plusX;
    const stool = loop.furniture.props.find(({ id }) => id === STOOL.id)!;
    act(loop, player(1), { type: 'interact_world', action: 'kick', targetId: stool.id });
    steps(loop, 2000);
    expect(stool.x).toBeGreaterThan(x + 2);
    expect(stool.x).toBeLessThan(x + 5);
    expect(stool).toMatchObject({ z, toppled: true });
    expect(noises(sent, 'kick_debris')).toHaveLength(2);
    expect(player(1).state.heldItem?.kind).toBe('throw_brick');
  });

  it('never pushes a prop through a wall, and leaves heavy ones where they are', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    // Stands between the player and the western outer wall.
    const { id: stoolId, position: [x, , z], radius } = propAt('prop_small_stool_1_-16_4');
    const wall = CASTLE_DATA.walls.find(({ id }) => id === 'col_wall_1_outer_02')!;
    match.placePlayer(player(1), [x + 1, 0, z]);
    player(1).state.yaw = YAW.minusX;
    const stool = loop.furniture.props.find(({ id }) => id === stoolId)!;
    act(loop, player(1), { type: 'interact_world', action: 'kick', targetId: stool.id });
    steps(loop, 2000);
    expect(stool.x).toBeCloseTo(wall.aabb.max[0] + radius);
    match.placePlayer(player(1), [CABINET.position[0] + 1.2, 0, CABINET.position[2]]);
    const before = noises(sent, 'kick_debris').length;
    act(loop, player(1), { type: 'interact_world', action: 'kick', targetId: CABINET.id });
    expect(noises(sent, 'kick_debris')).toHaveLength(before);
  });
});

describe('throwing', () => {
  const throwAt = (dirX: number, dirY: number, dirZ: number, power = 1) => ({ type: 'throw_held_item', dirX, dirY, dirZ, power }) as const;

  it('follows an arc and makes its noise where it lands, not where it was thrown', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    match.placePlayer(player(1), [0, 0, 5]);
    const bucket = give(match, player(1), 'throw_bucket');
    act(loop, player(1), throwAt(0, 0.2, 1, 0));
    expect(player(1).state.heldItem).toBeNull();
    expect(loop.furniture.flyingItemCount).toBe(1);
    expect(noises(sent, 'thrown_sabotage')).toEqual([]);
    steps(loop, 2000);
    expect(loop.furniture.flyingItemCount).toBe(0);
    const [impact] = noises(sent, 'thrown_sabotage');
    expect(impact).toMatchObject({ loudness: 95, sourceId: 'p1' });
    expect(impact!.z).toBeGreaterThan(8);
    expect(match.items.get(bucket)).toMatchObject({ y: 0, z: impact!.z });
  });

  it('stops at walls', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    match.placePlayer(player(1), [-4, 0, 10]);
    give(match, player(1), 'throw_brick');
    act(loop, player(1), throwAt(-1, 0, 0));
    steps(loop, 1000);
    const [impact] = noises(sent, 'thrown_sabotage');
    expect(impact!.x).toBeGreaterThan(-5.8); // The face of the courtyard wall.
    expect(impact!.x).toBeLessThan(-5.5);
  });

  it('blinds and staggers a rival close to the impact, but not the thrower or bystanders', () => {
    const { loop, match, player } = makeLoop({ mode: 'survival' }, 3);
    match.placePlayer(player(1), [-4, 0, 6]);
    match.placePlayer(player(2), [2, 0, 6]);
    match.placePlayer(player(3), [2, 0, 13]);
    give(match, player(1), 'dust_pouch');
    act(loop, player(1), throwAt(1, 0, 0));
    while (loop.furniture.flyingItemCount > 0) loop.step();
    expect(player(2).state.dustBlindUntilMs).toBe(match.nowMs + 4000);
    expect(player(2).staggerUntilMs).toBeGreaterThan(match.nowMs);
    expect(player(1).state.dustBlindUntilMs).toBe(0);
    expect(player(3).state.dustBlindUntilMs).toBe(0);

    const startX = player(2).state.x;
    walk(loop, player(2), 400, { yaw: YAW.minusX });
    expect(startX - player(2).state.x).toBeLessThan(3.2 * 0.4 * 0.5);
  });

  it('only works for sabotage items and real directions', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
    give(match, player(1), 'bricks');
    act(loop, player(1), throwAt(1, 0, 0));
    expect(player(1).state.heldItem?.kind).toBe('bricks');
    give(match, player(1), 'throw_brick');
    act(loop, player(1), throwAt(0, 0, 0));
    expect(player(1).state.heldItem?.kind).toBe('throw_brick');
  });
});

describe('sound bait', () => {
  it('goes off for the next rival, not for the player who set it', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    match.placePlayer(player(1), [0, 0, 8]);
    match.placePlayer(player(2), [-4, 0, 13]);
    const bait = give(match, player(1), 'sound_bait');
    act(loop, player(1), use(bait));
    steps(loop, 4000);
    expect(match.items.has(bait)).toBe(true);
    expect(noises(sent, 'thrown_sabotage')).toEqual([]);
    match.placePlayer(player(2), [0.5, 0, 8]);
    steps(loop, 100);
    expect(noises(sent, 'thrown_sabotage')).toEqual([expect.objectContaining({ loudness: 92, x: 0, z: 8 })]);
    expect(match.items.has(bait)).toBe(false);
    steps(loop, 1000);
    expect(noises(sent, 'thrown_sabotage')).toHaveLength(1);
  });
});
