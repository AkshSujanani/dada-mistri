import { describe, expect, it } from 'vitest';
import {
  CASTLE_BOUNDS, CASTLE_DATA, aabbContains, areActiveStoreysConnected, carriesHeavyCargo, type CatchRule, type GameMode,
} from '@dada-mistri/shared';
import { queuePlayerInput } from '../src/engine/InputValidator.js';
import { buildRoomState } from '../src/rooms/stateFilter.js';
import { Rng } from '../src/util/rng.js';
import { input, makeLoop } from './helpers.js';

const MINUTES = 12;

/** Seven bots that run about and press everything. Checks the invariants on every tick. */
function play(mode: GameMode, catchRule: CatchRule, seed: number) {
  const { loop, match } = makeLoop({ mode, catchRule, stairShiftPace: 'fast', proximityVoiceEnabled: true }, 7, { seed, dada: true });
  const rng = new Rng(seed + 1000);
  const headings = new Map<string, { yaw: number; sprint: boolean; crouch: boolean }>();
  const itemCount = match.items.size;
  const targets = [...CASTLE_DATA.cells, ...CASTLE_DATA.doors, CASTLE_DATA.bridgeSite, CASTLE_DATA.faucetSocket, ...CASTLE_DATA.props].map(({ id }) => id);
  const states = new Set<string>();

  while (!match.outcome && match.tick < MINUTES * 60 * 20) {
    for (const [id, player] of match.players) {
      if (!headings.has(id) || rng.next() < 0.03) {
        headings.set(id, { yaw: rng.range(-Math.PI, Math.PI), sprint: rng.next() < 0.3, crouch: rng.next() < 0.2 });
      }
      queuePlayerInput(player, input(player.lastQueuedSeq + 1, { moveZ: 1, ...headings.get(id) }));
      const roll = rng.next();
      const { x, z, storey } = player.state;
      const near = [...match.items.values()].find((item) => item.storey === storey && Math.hypot(item.x - x, item.z - z) < 2);
      if (roll < 0.1 && near) loop.enqueue(id, { type: 'interact_world', action: 'pickup', targetId: near.entityId });
      else if (roll < 0.12) loop.enqueue(id, { type: 'interact_world', action: rng.pick(['pickup', 'use'] as const), targetId: rng.pick(['key_1', 'key_2']) });
      else if (roll < 0.13) loop.enqueue(id, { type: 'throw_held_item', dirX: rng.range(-1, 1), dirY: rng.range(-1, 1), dirZ: rng.range(-1, 1), power: rng.next() });
      else if (roll < 0.15) loop.enqueue(id, { type: 'interact_world', action: rng.pick(['use', 'kick', 'slam'] as const), targetId: rng.pick(targets) });
      else if (roll < 0.151) loop.enqueue(id, { type: 'interact_world', action: 'drop', targetId: '' });
      else if (roll < 0.153) loop.enqueue(id, { type: 'voice_level', rms: rng.next() });
      if (player.state.capturedCellId) loop.enqueue(id, { type: 'capture_struggle_tick' });
    }
    loop.step();

    const { dada } = loop;
    states.add(dada.state.aiState);
    const spot = [dada.state.x, dada.state.y, dada.state.z] as const;
    if (!spot.every(Number.isFinite) || !aabbContains(CASTLE_BOUNDS, spot)) throw new Error(`Dada Mistri left the castle: ${spot}`);
    if (CASTLE_DATA.tunnels.some(({ aabb }) => aabbContains(aabb, spot))) throw new Error('INV-05: Dada Mistri is in a tunnel');
    for (const { state, tunnelId } of match.players.values()) {
      if (!aabbContains(CASTLE_BOUNDS, [state.x, state.y, state.z])) throw new Error(`${state.id} left the castle`);
      if (tunnelId !== null && carriesHeavyCargo(state.heldItem)) throw new Error('INV-06: heavy cargo in a tunnel');
    }
    // Items are only ever on the floor, in one hand, in the air, delivered or waiting to be restocked.
    const ids = [...match.items.keys(), ...[...match.players.values()].flatMap(({ state }) => (state.heldItem ? [state.heldItem.entityId] : []))];
    if (new Set(ids).size !== ids.length) throw new Error('INV-02: an item is in two places');
    if (ids.filter((id) => !id.startsWith('key_')).length > itemCount) throw new Error('An item was duplicated');
    if (match.lockedStoreys.length === 0 && !areActiveStoreysConnected(match.stairConnections.values())) throw new Error('INV-09: stairs disconnected');
  }
  return { loop, match, states };
}

describe('whole matches with seven random bots', () => {
  it.each([
    ['survival', 'two_strikes'], ['survival', 'capture_cell'], ['escape', 'two_strikes'], ['escape', 'capture_cell'],
  ] as const)('%s with %s keeps every invariant', (mode, catchRule) => {
    for (const seed of [1, 2]) {
      const { match, states, loop } = play(mode, catchRule, seed);
      if (mode === 'survival') expect(match.outcome).not.toBeNull();
      expect(states).toContain('chase');
      expect(states).toContain('investigate');
      const size = JSON.stringify(buildRoomState(loop, 'AAAAAA', 'in_match', { id: 'p1', role: 'player' })).length;
      expect(size).toBeLessThan(20_000);
      if (process.env.SOAK_LOG) {
        console.error(mode, catchRule, seed, (match.nowMs - match.startedAtMs) / 1000, match.outcome, [...states], size,
          [...match.players.values()].map(({ state }) => `${state.role[0]}${state.livesRemaining}`).join(' '));
      }
    }
  }, 60_000);
});
