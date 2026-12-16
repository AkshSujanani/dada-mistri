import { CASTLE_DATA, aabbCenter, type ItemKind, type ItemRef, type PlayerState, type WorldItemState } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { InteractionRaycaster, type Actor, type InteractAction } from '../src/player/InteractionRaycaster.js';
import { SpectatorController, storeyOccupancy } from '../src/player/SpectatorController.js';
import { escapeMode, player, roomState, survivalMode } from './helpers.js';

const raycaster = new InteractionRaycaster();
const item = (kind: ItemKind): ItemRef => ({ entityId: `${kind}#7`, kind, isHeavyCargo: ['bricks', 'cement', 'hose'].includes(kind) });
const loose = (kind: ItemKind, x: number, z: number): WorldItemState => ({ ...item(kind), storey: 1, x, y: 0, z });

/** What the key for `actions` would do for somebody standing at a point and facing `yaw`. */
function aim(
  at: [number, number], yaw: number, actions: InteractAction[], state = roomState(), heldItem: ItemRef | null = null, me: Partial<PlayerState> = {},
) {
  const actor: Actor = { x: at[0], y: 0, z: at[1], posture: 'stand', isInTunnel: false, heldItem };
  const candidates = raycaster.candidates(state, player({ ...me, x: at[0], z: at[1], heldItem }), actor);
  return raycaster.pick(candidates, { x: at[0], y: 1.7, z: at[1] }, yaw, -0.5, actions);
}

describe('InteractionRaycaster', () => {
  it('picks up loose items by entity id, and only with a free hand (INV-02)', () => {
    const state = roomState({ items: [loose('throw_brick', 0, -8.8), loose('dust_pouch', 0, -11.4)] });
    expect(aim([0, -10], 0, ['pickup'], state)).toMatchObject({ targetId: 'throw_brick#7', isPossible: true });
    expect(aim([0, -10], Math.PI, ['pickup'], state)).toMatchObject({ targetId: 'dust_pouch#7' });
    expect(aim([0, -10], 0, ['pickup'], state, item('cement'))).toMatchObject({ isPossible: false });
    expect(aim([0, -10], 0, ['kick'], state, item('cement'))).toMatchObject({ targetId: 'throw_brick#7' });
    expect(aim([0, -5], 0, ['pickup'], state)).toBeNull();
  });

  it('targets keys as key_1 and key_2, never while they fly (INV-07)', () => {
    const position = { storey: 1, x: 0, y: 0, z: -9 } as const;
    const withKey = (status: 'hidden' | 'flying' | 'dropped') => {
      const mode = escapeMode();
      mode.keys.key_2 = { id: 'key_2', status, holderId: null, position };
      return aim([0, -10], 0, ['pickup', 'use'], roomState({ mode }));
    };
    expect(withKey('hidden')).toMatchObject({ action: 'pickup', targetId: 'key_2' });
    expect(withKey('dropped')).toMatchObject({ action: 'pickup', targetId: 'key_2' });
    expect(withKey('flying')).toBeNull();
  });

  it('uses doors by door id until they are unlocked', () => {
    const [x, , z] = aabbCenter(CASTLE_DATA.doors[0]!.aabb);
    const mode = escapeMode();
    expect(aim([x, z - 1.4], 0, ['use'], roomState({ mode }))).toMatchObject({ targetId: 'door_1', isPossible: true });
    mode.doors.door_1.puzzleSolved = true;
    expect(aim([x, z - 1.4], 0, ['use'], roomState({ mode }))).toMatchObject({ isPossible: false });
    expect(aim([x, z - 1.4], 0, ['use'], roomState({ mode }), item('key_1'))).toMatchObject({ isPossible: true });
    mode.doors.door_1.unlocked = true;
    expect(aim([x, z - 1.4], 0, ['use'], roomState({ mode }))).toBeNull();
    expect(aim([x, z - 1.4], 0, ['slam'], roomState({ mode }))).toMatchObject({ targetId: 'door_1' });
  });

  it('walks through the faucet and bridge steps', () => {
    const [fx, , fz] = aabbCenter(CASTLE_DATA.faucetSocket.aabb);
    const bridge = [0, CASTLE_DATA.bridgeSite.aabb.min[2] - 0.8] as [number, number];
    const mode = escapeMode();
    const state = roomState({ mode });
    expect(aim([fx, fz - 1.2], 0, ['use'], state, item('hose'))).toBeNull();
    mode.doors.door_1.unlocked = true;
    mode.doors.door_2.unlocked = true;
    expect(aim([fx, fz - 1.2], 0, ['use'], state)).toMatchObject({ targetId: 'faucet_socket', isPossible: false });
    expect(aim([fx, fz - 1.2], 0, ['use'], state, item('hose'))).toMatchObject({ targetId: 'faucet_socket', isPossible: true });
    expect(aim(bridge, 0, ['use'], state, item('hose'))).toMatchObject({ targetId: 'bridge_site', isPossible: false });
    mode.hoseState = 'attached_to_faucet';
    expect(aim(bridge, 0, ['use'], state, item('hose'))).toMatchObject({ isPossible: true });
    expect(aim(bridge, 0, ['use'], state, item('bricks'))).toMatchObject({ isPossible: true });
    mode.hoseState = 'connected_to_bridge';
    mode.suppliesDelivered = { bricks: true, cement: true, mason_tools: true };
    expect(aim(bridge, 0, ['use'], state)).toMatchObject({ isPossible: false });
    mode.faucetValveOpen = true;
    expect(aim(bridge, 0, ['use'], state)).toMatchObject({ targetId: 'bridge_site', isPossible: true });
  });

  it('opens a cell only while somebody is inside, and gives prisoners nothing to do', () => {
    const cell = CASTLE_DATA.cells[0]!;
    const [x] = aabbCenter(cell.aabb);
    const at: [number, number] = [x, cell.aabb.max[2] + 0.8];
    const prisoner = player({ id: 'p2', name: 'Ravi', capturedCellId: cell.id });
    expect(aim(at, Math.PI, ['use'])).toBeNull();
    expect(aim(at, Math.PI, ['use'], roomState({ players: [player(), prisoner] }))).toMatchObject({ targetId: cell.id, label: 'Free Ravi' });
    const state = roomState({ items: [loose('throw_brick', 0, -9)] });
    expect(aim([0, -10], 0, ['pickup'], state, null, { capturedCellId: cell.id })).toBeNull();
  });

  it('slams tunnel hatches by id and arms a held bait by its own id', () => {
    const tunnel = CASTLE_DATA.tunnels[0]!;
    const z = aabbCenter(tunnel.aabb)[2];
    expect(aim([tunnel.aabb.min[0] - 1, z], Math.PI / 2, ['slam'], roomState({ mode: survivalMode as never }))).toMatchObject({ targetId: tunnel.id });
    expect(InteractionRaycaster.armHeldBait(item('sound_bait'))).toEqual({ type: 'interact_world', action: 'use', targetId: 'sound_bait#7' });
    expect(InteractionRaycaster.armHeldBait(item('throw_brick'))).toBeNull();
  });
});

describe('SpectatorController', () => {
  const players = [player({ id: 'a', name: 'A' }), player({ id: 'out', role: 'eliminated_spectator' }), player({ id: 'b', name: 'B', storey: 4, y: 12 })];

  it('cycles through active players only, and moves on when one is eliminated', () => {
    const spectator = new SpectatorController();
    expect(spectator.update(players, 0.016).label).toBe('A');
    spectator.cycle(1, players);
    expect(spectator.update(players, 0.016)).toMatchObject({ label: 'B', storey: 4 });
    expect(spectator.followedId).toBe('b');
    expect(spectator.update(players.slice(0, 2), 0.016).label).toBe('A');
    expect(spectator.update([], 0.016).label).toBe(spectator.cams[0]!.label);
  });

  it('has castle cams on every storey, all inside the walls', () => {
    const { cams } = new SpectatorController();
    expect(new Set(cams.map(({ storey }) => storey)).size).toBe(5);
    expect(cams.map(({ id }) => id)).toEqual(expect.arrayContaining(['cam_bridge', 'cam_door_faucet_1', 'cam_door_faucet_2']));
    for (const { eye, storey } of cams) {
      expect(Math.abs(eye.x)).toBeLessThan(18);
      expect(Math.abs(eye.z)).toBeLessThan(14);
      expect(Math.floor(eye.y / 4) + 1).toBe(storey);
      expect(CASTLE_DATA.walls.filter(({ aabb: { min, max } }) =>
        eye.x > min[0] && eye.x < max[0] && eye.y > min[1] && eye.y < max[1] && eye.z > min[2] && eye.z < max[2])).toEqual([]);
    }
  });

  it('lists who is on which storey', () => {
    const rows = storeyOccupancy(players, { x: 0, y: 0, z: 0, yaw: 0, storey: 2, aiState: 'patrol', phaseTelegraph: null });
    expect(rows.map(({ storey, players: there, hasDada }) => [storey, there.map(({ name }) => name), hasDada]))
      .toEqual([[5, [], false], [4, ['B'], false], [3, [], false], [2, [], true], [1, ['A'], false]]);
  });
});
