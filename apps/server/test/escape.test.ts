import { describe, expect, it } from 'vitest';
import {
  CASTLE_DATA, HEAVY_CARGO_KINDS, aabbCenter, aabbsOverlap, type CastleData, type DoorId, type ItemKind, type Vec3,
} from '@dada-mistri/shared';
import { EscapeModeController, ESCAPE_GRACE_MS } from '../src/modes/EscapeModeController.js';
import type { MatchPlayer } from '../src/engine/Match.js';
import { act, eventsOf, give, makeLoop, pickup, steps, use, walk, YAW } from './helpers.js';
import { solve, spoil } from './solver.js';

const [DOOR_1, DOOR_2] = (['door_1', 'door_2'] as const).map((id) => CASTLE_DATA.doors.find(({ doorId }) => doorId === id)!.aabb);
const FAUCET = CASTLE_DATA.faucetSocket.aabb;
const BRIDGE = CASTLE_DATA.bridgeSite.aabb;

/** Where to stand for each job. Both doors, the faucet and the bridge are approached from the north. */
const SPOTS = {
  door_1: [aabbCenter(DOOR_1!)[0], 0, DOOR_1!.min[2] - 0.7],
  door_2: [aabbCenter(DOOR_2!)[0], 0, DOOR_2!.min[2] - 0.7],
  faucet: [aabbCenter(FAUCET)[0], 0, FAUCET.min[2] - 1],
  bridge: [0, 0, BRIDGE.min[2] - 1],
  exit: [0, 0, BRIDGE.max[2] + 1],
} as const satisfies Record<string, Vec3>;

function setUp(
  count = 1, config: Parameters<typeof makeLoop>[0] = {}, castle: CastleData = CASTLE_DATA,
  spots: Record<keyof typeof SPOTS, Vec3> = SPOTS,
) {
  const context = makeLoop({ mode: 'escape', ...config }, count, { castle });
  const mode = context.loop.mode as EscapeModeController;
  const { loop, match } = context;
  const put = (player: MatchPlayer, spot: keyof typeof spots): void => match.placePlayer(player, spots[spot]);
  const takeKey = (player: MatchPlayer, doorId: DoorId): void => {
    const key = mode.getState().keys[doorId === 'door_1' ? 'key_1' : 'key_2'];
    match.placePlayer(player, [key.x, key.y, key.z]);
    act(loop, player, pickup(key.id));
  };
  const unlock = (player: MatchPlayer, doorId: DoorId): void => {
    takeKey(player, doorId);
    put(player, doorId);
    act(loop, player, use(doorId));
    act(loop, player, { type: 'puzzle_submit', doorId, payload: solve(mode.puzzles.get(doorId).prompt) });
  };
  const deliver = (player: MatchPlayer, kind: ItemKind): void => {
    put(player, 'bridge');
    give(match, player, kind);
    act(loop, player, use('bridge_site'));
  };
  const prepareBridge = (player: MatchPlayer): void => {
    unlock(player, 'door_1');
    unlock(player, 'door_2');
    give(match, player, 'hose');
    put(player, 'faucet');
    act(loop, player, use('faucet_socket'));
    put(player, 'bridge');
    act(loop, player, use('bridge_site'));
    put(player, 'faucet');
    act(loop, player, use('faucet_socket'));
    for (const kind of ['bricks', 'cement', 'mason_tools'] as const) deliver(player, kind);
  };
  return { ...context, mode, put, takeKey, unlock, deliver, prepareBridge };
}

it('scatters all supplies where heavy cargo can get out again', () => {
  for (let seed = 0; seed < 30; seed += 1) {
    const { match } = makeLoop({ mode: 'escape' }, 7, { seed });
    const items = [...match.items.values()];
    for (const kind of ['bricks', 'cement', 'mason_tools', 'hose'] as const) expect(items.some((item) => item.kind === kind)).toBe(true);
    expect(items.some(({ kind }) => kind === 'key_1' || kind === 'key_2')).toBe(false);
    for (const item of items.filter(({ kind }) => (HEAVY_CARGO_KINDS as readonly ItemKind[]).includes(kind))) {
      const spawn = CASTLE_DATA.spawns.items.find(({ position: [x, y, z] }) => x === item.x && y === item.y && z === item.z)!;
      expect(spawn.allowsHeavyCargo).toBe(true);
      expect(item.isHeavyCargo).toBe(true);
    }
  }
});

describe('faucet doors', () => {
  it('need both the right key and the solved puzzle, in any order', () => {
    const { loop, mode, put, takeKey, match, player } = setUp();
    put(player(1), 'door_1');
    act(loop, player(1), { type: 'puzzle_submit', doorId: 'door_1', payload: solve(mode.puzzles.get('door_1').prompt) });
    expect(mode.getState().doors.door_1).toMatchObject({ puzzleSolved: true, keyInserted: false, unlocked: false });

    takeKey(player(1), 'door_2');
    put(player(1), 'door_1');
    act(loop, player(1), use('door_1')); // Wrong key.
    expect(player(1).state.heldItem?.kind).toBe('key_2');
    expect(mode.getState().doors.door_1.unlocked).toBe(false);
    match.dropHeldItem(player(1));

    walk(loop, player(1), 1000, { yaw: YAW.plusZ });
    expect(player(1).state.z).toBeLessThan(DOOR_1!.min[2]);
    takeKey(player(1), 'door_1');
    put(player(1), 'door_1');
    act(loop, player(1), use('door_faucet_1'));
    expect(mode.getState().doors.door_1).toMatchObject({ keyInserted: true, unlocked: true });
    expect(mode.getState().keys.key_1).toMatchObject({ status: 'used', holderId: null });
    expect(player(1).state.heldItem).toBeNull();
    walk(loop, player(1), 1000, { yaw: YAW.plusZ });
    expect(player(1).state.z).toBeGreaterThan(DOOR_1!.max[2]);
  });

  it('sound the alarm and scramble after a wrong answer', () => {
    const { loop, mode, put, sent, player } = setUp(2);
    put(player(1), 'door_1');
    put(player(2), 'door_1');
    act(loop, player(2), use('door_1'));
    const [prompt] = eventsOf(sent, 'puzzle_prompt');
    expect(prompt).toMatchObject({ doorId: 'door_1', version: 1, promptData: mode.puzzles.get('door_1').prompt });

    act(loop, player(1), { type: 'puzzle_submit', doorId: 'door_1', payload: spoil(mode.puzzles.get('door_1').prompt) });
    steps(loop, 50);
    expect(eventsOf(sent, 'puzzle_result')).toEqual([{ type: 'puzzle_result', doorId: 'door_1', accepted: false, mutated: true }]);
    expect(mode.getState().doors.door_1.puzzleVersion).toBe(2);
    const alarms = eventsOf(sent.filter(({ audience }) => audience === 'spectators'), 'noise_impulse').filter(({ event }) => event.kind === 'puzzle_alarm');
    expect(alarms).toEqual([expect.objectContaining({ event: expect.objectContaining({ loudness: 95, storey: 1 }) })]);
    // Both players at the door see the new puzzle.
    const updates = sent.filter(({ event }) => event.type === 'puzzle_prompt' && event.version === 2);
    expect(updates.flatMap(({ audience }) => audience).sort()).toEqual(['p1', 'p2']);
  });

  it('ignore answers from afar and malformed payloads without an alarm', () => {
    const { loop, mode, put, sent, player, match } = setUp();
    match.placePlayer(player(1), [0, 0, 0]);
    act(loop, player(1), { type: 'puzzle_submit', doorId: 'door_1', payload: solve(mode.puzzles.get('door_1').prompt) });
    put(player(1), 'door_1');
    for (const payload of [null, 'door', { type: 'pipe_valve', turns: ['1'] }, { type: 'pipe_valve', turns: Array(99).fill(1) }]) {
      act(loop, player(1), { type: 'puzzle_submit', doorId: 'door_1', payload });
    }
    expect(mode.getState().doors.door_1).toMatchObject({ puzzleSolved: false, puzzleVersion: 1 });
    expect(eventsOf(sent, 'puzzle_result')).toEqual([]);
  });

  it('change their unfinished puzzle when the stairs shift, but not a solved one', () => {
    const { loop, mode, put, player } = setUp();
    put(player(1), 'door_1');
    act(loop, player(1), { type: 'puzzle_submit', doorId: 'door_1', payload: solve(mode.puzzles.get('door_1').prompt) });
    while (!loop.stairs.getStates().some(({ phase }) => phase === 'shifting')) {
      mode.puzzles.touch('door_2', loop.match.nowMs); // Rules out the idle timer.
      loop.step();
    }
    expect(mode.getState().doors.door_1.puzzleVersion).toBe(1);
    expect(mode.getState().doors.door_2.puzzleVersion).toBe(2);
  });
});

describe('water and bridge', () => {
  it('routes the hose from the faucet to the bridge before the valve does anything', () => {
    const { loop, mode, put, unlock, match, player } = setUp();
    unlock(player(1), 'door_1');
    const hose = give(match, player(1), 'hose');
    put(player(1), 'bridge');
    act(loop, player(1), use('bridge_site'));
    put(player(1), 'faucet');
    act(loop, player(1), use('faucet_socket'));
    expect(mode.getState().hoseState).toBe('unattached'); // Door 2 is still shut.

    match.dropHeldItem(player(1));
    unlock(player(1), 'door_2');
    put(player(1), 'faucet');
    act(loop, player(1), use('faucet_socket'));
    expect(mode.getState()).toMatchObject({ hoseState: 'unattached', faucetValveOpen: false });
    act(loop, player(1), pickup(hose));
    act(loop, player(1), use('faucet_socket'));
    expect(mode.getState()).toMatchObject({ hoseState: 'attached_to_faucet', faucetValveOpen: false });
    expect(player(1).state.heldItem?.entityId).toBe(hose);
    put(player(1), 'bridge');
    act(loop, player(1), use('bridge_site'));
    expect(mode.getState().hoseState).toBe('connected_to_bridge');
    expect(player(1).state.heldItem).toBeNull();
    put(player(1), 'faucet');
    act(loop, player(1), use('faucet_socket'));
    expect(mode.getState().faucetValveOpen).toBe(true);
  });

  it('will not build while anything is missing', () => {
    const { loop, mode, put, deliver, player } = setUp();
    for (const kind of ['bricks', 'cement', 'mason_tools'] as const) deliver(player(1), kind);
    expect(mode.getState().suppliesDelivered).toEqual({ bricks: true, cement: true, mason_tools: true });
    put(player(1), 'bridge');
    act(loop, player(1), use('bridge_site'));
    steps(loop, 2000);
    expect(mode.getState().bridgeProgress).toBe(0);
  });

  it('keeps a second load of the same supply in the hand', () => {
    const { deliver, player } = setUp();
    deliver(player(1), 'bricks');
    expect(player(1).state.heldItem).toBeNull();
    deliver(player(1), 'bricks');
    expect(player(1).state.heldItem?.kind).toBe('bricks');
  });

  it('blocks the chasm until the bridge is complete, then lets the team cross and win', () => {
    const { loop, match, mode, put, prepareBridge, sent, player } = setUp(2);
    prepareBridge(player(1));
    put(player(1), 'bridge');
    walk(loop, player(1), 1500, { yaw: YAW.plusZ });
    expect(player(1).state.z).toBeLessThan(BRIDGE.min[2]);
    const { x, y, z } = player(1).state;
    expect(aabbsOverlap(BRIDGE, { min: [x - 0.3, y, z - 0.3], max: [x + 0.3, y + 1.8, z + 0.3] })).toBe(false);

    steps(loop, 100);
    act(loop, player(1), use('bridge_site'));
    steps(loop, 10_000);
    const halfway = mode.getState().bridgeProgress;
    expect(halfway).toBeCloseTo(100 / 6, 0);
    const hammering = eventsOf(sent.filter(({ audience }) => audience === 'spectators'), 'noise_impulse').filter(({ event }) => event.kind === 'bridge_build');
    expect(hammering.length).toBeGreaterThanOrEqual(9);
    expect(hammering[0]!.event.loudness).toBe(75);

    // Walking away stops the work. A second builder speeds it up.
    walk(loop, player(1), 200, { yaw: YAW.minusZ });
    const paused = mode.getState().bridgeProgress;
    steps(loop, 2000);
    expect(mode.getState().bridgeProgress).toBe(paused);
    for (const index of [1, 2]) {
      put(player(index), 'bridge');
      loop.step();
      act(loop, player(index), use('bridge_site'));
    }
    const before = mode.getState().bridgeProgress;
    steps(loop, 6000);
    expect(mode.getState().bridgeProgress - before).toBeCloseTo(15, 0);

    steps(loop, 40_000);
    expect(mode.getState().bridgeProgress).toBe(100);
    expect(match.outcome).toBeNull();
    walk(loop, player(1), 1500, { yaw: YAW.plusZ });
    expect(player(1).escaped).toBe(true);
    expect(loop.mode.canCatch(player(1))).toBe(false);
    expect(match.outcome).toBeNull(); // Waits for player 2.
    walk(loop, player(2), 1500, { yaw: YAW.plusZ });
    expect(match.outcome).toEqual({ winnerIds: ['p1', 'p2'], reason: 'escaped' });
  });

  it('does not wait for stragglers for ever', () => {
    const { loop, match, mode, prepareBridge, put, player } = setUp(2);
    prepareBridge(player(1));
    act(loop, player(1), use('bridge_site'));
    for (let guard = 0; mode.getState().bridgeProgress < 100 && guard < 2000; guard += 1) loop.step();
    expect(mode.getState().bridgeProgress).toBe(100);
    put(player(1), 'exit');
    steps(loop, ESCAPE_GRACE_MS);
    expect(match.outcome).toBeNull();
    steps(loop, 100);
    expect(match.outcome).toEqual({ winnerIds: ['p1'], reason: 'escaped' });
  });
});

describe('the far side of the bridge', () => {
  /** The same castle with its bridge in the foyer, reaching up to the north (-Z) wall. */
  const northern: CastleData = {
    ...CASTLE_DATA, bridgeSite: { ...CASTLE_DATA.bridgeSite, aabb: { min: [-5.8, 0, -13.6], max: [5.8, 2.5, -10.6] } },
  };
  const northernSpots = { ...SPOTS, bridge: [0, 0, -9.6], exit: [0, 0, -13] } as const;

  it.each([
    ['south (+Z), past the bridge', CASTLE_DATA, SPOTS, [8, 9.2, 10.5, 11.9], 12.1],
    ['north (-Z), at the end of the bridge', northern, northernSpots, [-9.6, -10.8, -12.1, -12.5], -12.7],
  ] as const)('is %s', (_, castle, spots, notAcross, across) => {
    const { loop, match, mode, prepareBridge, put, player } = setUp(1, {}, castle, spots);
    put(player(1), 'exit');
    loop.step();
    expect(player(1).escaped).toBe(false); // There is no bridge yet.

    prepareBridge(player(1));
    act(loop, player(1), use('bridge_site'));
    for (let guard = 0; mode.getState().bridgeProgress < 100 && guard < 2000; guard += 1) loop.step();
    expect(mode.getState().bridgeProgress).toBe(100);
    for (const z of notAcross) {
      match.placePlayer(player(1), [0, 0, z]);
      loop.step();
      expect(player(1).escaped, `z = ${z}`).toBe(false);
    }
    // The right depth, but beside the bridge or on another storey.
    for (const elsewhere of [[-9, 0, across], [0, 4, across]] as const) {
      match.placePlayer(player(1), elsewhere);
      loop.step();
      expect(player(1).escaped).toBe(false);
    }
    match.placePlayer(player(1), [0, 0, across]);
    loop.step();
    expect(player(1).escaped).toBe(true);
    expect(match.outcome).toEqual({ winnerIds: ['p1'], reason: 'escaped' });
  });
});

describe('getting caught', () => {
  it('two strikes: first an open holding cell, then out', () => {
    const { loop, mode, takeKey, match, sent, player } = setUp(2);
    takeKey(player(1), 'door_1');
    const { x, y, z } = player(1).state;
    mode.onPlayerCaught(player(1));
    expect(player(1).state).toMatchObject({ livesRemaining: 1, capturedCellId: null, heldItem: null, role: 'player' });
    expect(CASTLE_DATA.cells.some(({ aabb }) => player(1).state.x > aabb.min[0] && player(1).state.x < aabb.max[0] && player(1).state.z > aabb.min[2] && player(1).state.z < aabb.max[2])).toBe(true);
    expect(mode.getState().keys.key_1).toMatchObject({ status: 'dropped', x, y, z, nextFlightAtMs: match.nowMs + 30_000 });
    mode.onPlayerCaught(player(1));
    loop.step();
    expect(player(1).state.role).toBe('eliminated_spectator');
    expect(match.outcome).toBeNull();
    mode.onPlayerCaught(player(2));
    mode.onPlayerCaught(player(2));
    loop.step();
    expect(match.outcome).toEqual({ winnerIds: [], reason: 'all_caught' });
    expect(eventsOf(sent, 'player_caught').map(({ eliminated }) => eliminated)).toEqual([false, true, false, true]);
  });

  it('capture cell: only a teammate can open it', () => {
    const { loop, mode, match, player } = setUp(2, { catchRule: 'capture_cell' });
    mode.onPlayerCaught(player(1));
    const cell = CASTLE_DATA.cells.find(({ id }) => id === player(1).state.capturedCellId)!;
    for (let tick = 0; tick < 200; tick += 1) act(loop, player(1), { type: 'capture_struggle_tick' });
    act(loop, player(1), use(cell.id));
    act(loop, player(2), use(cell.id)); // Too far away.
    expect(player(1).state.capturedCellId).toBe(cell.id);

    // Every cell stands against the north wall, so rescuers come from the south.
    match.placePlayer(player(2), [aabbCenter(cell.aabb)[0], cell.aabb.min[1], cell.aabb.max[2] + 1]);
    act(loop, player(2), use(cell.id));
    expect(player(1).state.capturedCellId).toBeNull();
    expect(match.outcome).toBeNull();
    for (const index of [1, 2]) mode.onPlayerCaught(player(index));
    loop.step();
    expect(match.outcome).toEqual({ winnerIds: [], reason: 'all_caught' });
  });
});

it('draws him to the keys and the courtyard, and speeds him up as the bridge grows', () => {
  const { loop, mode, prepareBridge, player } = setUp();
  const { key_1, key_2 } = mode.getState().keys;
  expect(mode.aiModifiers()).toMatchObject({ speed: 1, hearing: 1, patrolRoomIds: [key_1.roomId, key_2.roomId, 'room_1_courtyard'] });
  prepareBridge(player(1));
  act(loop, player(1), use('bridge_site'));
  steps(loop, 30_000);
  expect(mode.aiModifiers().speed).toBeGreaterThan(1.1);
});
