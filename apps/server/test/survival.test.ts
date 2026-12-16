import { describe, expect, it } from 'vitest';
import { CASTLE_DATA, aabbContains, type Storey } from '@dada-mistri/shared';
import {
  CELL_GRACE_MS, CELL_WINDOW_MS, LOCKDOWN_INTERVAL_MS, MATCH_LENGTH_MS, STRUGGLES_TO_ESCAPE, STRUGGLE_MIN_INTERVAL_MS,
} from '../src/modes/SurvivalModeController.js';
import type { SimulationLoop } from '../src/engine/SimulationLoop.js';
import { act, eventsOf, give, makeLoop, steps, walk, YAW, type Sent } from './helpers.js';

const stateOf = (loop: SimulationLoop) => {
  const state = loop.mode.getState();
  if (state.mode !== 'survival') throw new Error('wrong mode');
  return state;
};
const noisesFrom = (sent: readonly Sent[], id: string) =>
  eventsOf(sent.filter(({ audience }) => audience === 'spectators'), 'noise_impulse').map(({ event }) => event).filter(({ sourceId }) => sourceId === id);

/** Keeps everybody healthy, so that only the clock matters. */
function keepAlive(loop: SimulationLoop): void {
  for (const player of loop.match.players.values()) player.health = 100;
}

describe('lockdown', () => {
  it.each(['normal', 'turbo'] as const)('locks 5, 1, 4, 2 at %s speed, each with a 15 s warning', (survivalFogSpeed) => {
    const { loop, match } = makeLoop({ mode: 'survival', survivalFogSpeed }, 5);
    const locks: Array<[Storey, number]> = [];
    let warnedAt = 0;
    while (!match.outcome) {
      const before = stateOf(loop);
      loop.step();
      keepAlive(loop);
      const after = stateOf(loop);
      if (before.warningStorey === null && after.warningStorey !== null) {
        warnedAt = match.nowMs;
        expect(after.warningEndsAtMs! - match.nowMs).toBeGreaterThan(14_900);
      }
      if (after.lockedStoreys.length > before.lockedStoreys.length) {
        const storey = after.lockedStoreys.at(-1)!;
        expect(before.warningStorey).toBe(storey);
        expect((match.nowMs - warnedAt) / 1000).toBeCloseTo(15, 0);
        locks.push([storey, match.nowMs]);
      }
    }
    expect(locks.map(([storey]) => storey)).toEqual([5, 1, 4, 2]);
    const [min, max] = LOCKDOWN_INTERVAL_MS[survivalFogSpeed];
    locks.reduce((previous, [, at]) => {
      expect(at - previous).toBeGreaterThanOrEqual(min);
      expect(at - previous).toBeLessThanOrEqual(max + 50);
      return at;
    }, match.startedAtMs);
    // All five players are still standing when time runs out, so they share the win.
    expect(match.nowMs - match.startedAtMs).toBe(MATCH_LENGTH_MS[survivalFogSpeed]);
    expect(match.outcome).toEqual({ winnerIds: ['p1', 'p2', 'p3', 'p4', 'p5'], reason: 'time_expired' });
  });

  it('makes players in the fog cough, takes their lives and spares everybody else', () => {
    const { loop, match, sent, player } = makeLoop({ mode: 'survival', catchRule: 'two_strikes' }, 5);
    match.lockedStoreys = [5];
    match.placePlayer(player(1), [5, 16, 2]);
    for (const index of [2, 3, 4, 5]) match.placePlayer(player(index), [5, 8, 2]);
    give(match, player(1), 'throw_brick');
    steps(loop, 6000);
    expect(noisesFrom(sent, 'p1').filter(({ kind }) => kind === 'cough').length).toBeGreaterThanOrEqual(4);
    expect(player(1).health).toBeLessThan(60);
    expect(player(2).health).toBe(100);
    steps(loop, 8000);
    expect(player(1).state).toMatchObject({ livesRemaining: 1, role: 'player', heldItem: null });
    expect(player(1).state.storey).not.toBe(5);
    expect(player(1).health).toBe(100);
  });

  it('ends in a draw when the fog takes the last players in the same tick', () => {
    const { loop, match, player } = makeLoop({ mode: 'survival', catchRule: 'capture_cell' }, 2);
    match.lockedStoreys = [5];
    for (const index of [1, 2]) match.placePlayer(player(index), [5, 16, 2]);
    steps(loop, 14_000);
    expect(match.outcome).toEqual({ winnerIds: ['p1', 'p2'], reason: 'draw' });
  });
});

describe('sudden death', () => {
  it('starts when 3 players remain, stops the stairs and doubles the threat', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 5);
    steps(loop, 100);
    const calm = loop.mode.aiModifiers();
    match.eliminate(player(1));
    steps(loop, 100);
    expect(stateOf(loop)).toMatchObject({ suddenDeath: false, alivePlayerCount: 4 });
    match.eliminate(player(2));
    steps(loop, 100);
    expect(stateOf(loop)).toMatchObject({ suddenDeath: true, alivePlayerCount: 3 });
    expect(loop.mode.aiModifiers().speed).toBe(calm.speed * 2);
    expect(loop.mode.aiModifiers().hearing).toBe(calm.hearing * 2);
    expect(stateOf(loop).nextLockdownAtMs! - match.nowMs).toBeLessThanOrEqual(20_000);
    const layout = JSON.stringify([...match.stairConnections]);
    for (let second = 0; second < 80; second += 1) {
      steps(loop, 1000);
      keepAlive(loop);
    }
    expect(JSON.stringify([...match.stairConnections])).toBe(layout);
    expect(eventsOf(sent, 'stair_warning')).toEqual([]);
    expect(match.lockedStoreys).toEqual([5, 1, 4, 2]);
  });

  it('starts in the last 90 seconds whoever is left, but not at once in a small lobby', () => {
    const { loop, match } = makeLoop({ mode: 'survival' }, 3);
    steps(loop, 1000);
    expect(stateOf(loop).suddenDeath).toBe(false);
    while (!stateOf(loop).suddenDeath) {
      loop.step();
      keepAlive(loop);
    }
    expect(stateOf(loop).matchEndsAtMs - match.nowMs).toBe(90_000);
  });

  it('gets steadily worse before that, too', () => {
    const { loop } = makeLoop({ mode: 'survival' }, 5);
    const atStart = loop.mode.aiModifiers();
    loop.match.nowMs += 180_000;
    const later = loop.mode.aiModifiers();
    expect(later.speed).toBeGreaterThan(atStart.speed);
    expect(later.hearing).toBeGreaterThan(atStart.hearing);
    expect(later.phaseCooldown).toBeLessThan(atStart.phaseCooldown);
  });
});

describe('anti-camp', () => {
  it('makes a player cough after 20 s within 2.5 m, even if they pace up and down', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    match.placePlayer(player(1), [-4, 8, 1]);
    match.placePlayer(player(2), [-4, 8, 0]);
    const coughs = (id: string) => noisesFrom(sent, id).filter(({ kind }) => kind === 'cough');
    for (let second = 0; second < 19; second += 1) {
      walk(loop, player(1), 500, { yaw: YAW.plusX });
      walk(loop, player(1), 500, { yaw: YAW.minusX });
    }
    expect(coughs('p1')).toEqual([]);
    walk(loop, player(1), 1000, { yaw: YAW.plusX, moveZ: 0 });
    steps(loop, 1500);
    expect(coughs('p1')).toHaveLength(1);
    expect(coughs('p1')[0]!.loudness).toBe(65);
  });

  it('leaves players alone who keep moving on', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival' }, 2);
    match.placePlayer(player(1), [-5, 8, 0]);
    for (let lap = 0; lap < 12; lap += 1) walk(loop, player(1), 2500, { yaw: lap % 2 ? YAW.minusX : YAW.plusX });
    expect(noisesFrom(sent, 'p1').filter(({ kind }) => kind === 'cough')).toEqual([]);
  });
});

describe('two strikes', () => {
  it('respawns on an open storey first and eliminates second', () => {
    const { loop, match, player, sent } = makeLoop({ mode: 'survival', catchRule: 'two_strikes' }, 5);
    match.lockedStoreys = [5, 1];
    match.warningStorey = 4;
    const bottle = give(match, player(1), 'throw_bottle');
    match.placePlayer(player(1), [5, 8, 2]);
    loop.mode.onPlayerCaught(player(1));
    expect(player(1).state).toMatchObject({ livesRemaining: 1, role: 'player', heldItem: null, capturedCellId: null });
    expect([2, 3]).toContain(player(1).state.storey);
    expect(match.items.get(bottle)).toMatchObject({ x: 5, y: 8, z: 2, storey: 3 });
    expect(loop.mode.canCatch(player(1))).toBe(false);
    steps(loop, 3000);
    expect(loop.mode.canCatch(player(1))).toBe(true);
    loop.mode.onPlayerCaught(player(1));
    expect(player(1).state).toMatchObject({ livesRemaining: 0, role: 'eliminated_spectator' });
    expect(eventsOf(sent, 'player_caught')).toEqual([
      { type: 'player_caught', playerId: 'p1', mode: 'two_strikes', cellId: null, eliminated: false },
      { type: 'player_caught', playerId: 'p1', mode: 'two_strikes', cellId: null, eliminated: true },
    ]);
  });

  it('is won by the last player standing', () => {
    const { loop, match, player } = makeLoop({ mode: 'survival' }, 3);
    match.eliminate(player(1));
    loop.step();
    expect(match.outcome).toBeNull();
    loop.disconnect('p2');
    loop.step();
    expect(match.outcome).toEqual({ winnerIds: ['p3'], reason: 'last_survivor' });
  });
});

describe('capture cell', () => {
  const capture = () => {
    const context = makeLoop({ mode: 'survival', catchRule: 'capture_cell' }, 5);
    context.match.lockedStoreys = [5];
    context.match.warningStorey = 1;
    context.loop.mode.onPlayerCaught(context.player(1));
    return context;
  };

  it('seals the player in a cell on a safe storey, where they cannot act or walk out', () => {
    const { loop, match, player, sent } = capture();
    const cell = CASTLE_DATA.cells.find(({ id }) => id === player(1).state.capturedCellId)!;
    expect([2, 3, 4]).toContain(cell.storey);
    expect(eventsOf(sent, 'player_caught')).toEqual([
      { type: 'player_caught', playerId: 'p1', mode: 'capture_cell', cellId: cell.id, eliminated: false },
    ]);
    for (const yaw of Object.values(YAW)) walk(loop, player(1), 2000, { yaw, sprint: true });
    const { x, y, z } = player(1).state;
    expect(aabbContains(cell.aabb, [x, y, z], 0.01)).toBe(true);
    expect(match.players.get('p1')!.state.capturedCellId).toBe(cell.id);
  });

  it('opens after enough loud struggling, however fast the client sends it', () => {
    const { loop, match, player, sent } = capture();
    const started = match.nowMs;
    let ticks = 0;
    while (player(1).state.capturedCellId !== null && ticks++ < 1000) act(loop, player(1), { type: 'capture_struggle_tick' });
    expect(match.nowMs - started).toBeGreaterThanOrEqual((STRUGGLES_TO_ESCAPE - 1) * STRUGGLE_MIN_INTERVAL_MS);
    const clatter = noisesFrom(sent, 'p1').filter(({ loudness }) => loudness === 80);
    expect(clatter.length).toBeGreaterThanOrEqual(STRUGGLES_TO_ESCAPE - 1);
    expect(player(1).state.role).toBe('player');
  });

  it('eliminates prisoners he reaches after a grace period, and those who run out of time', () => {
    const found = capture();
    expect(found.loop.mode.canCatch(found.player(1))).toBe(false);
    steps(found.loop, CELL_GRACE_MS);
    expect(found.loop.mode.canCatch(found.player(1))).toBe(true);
    found.loop.mode.onPlayerCaught(found.player(1));
    expect(found.player(1).state.role).toBe('eliminated_spectator');

    const forgotten = capture();
    steps(forgotten.loop, CELL_WINDOW_MS - 100);
    expect(forgotten.player(1).state.role).toBe('player');
    steps(forgotten.loop, 200);
    expect(forgotten.player(1).state.role).toBe('eliminated_spectator');
  });
});
