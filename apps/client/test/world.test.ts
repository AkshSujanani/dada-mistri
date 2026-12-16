import { CASTLE_DATA, aabbCenter, defaultStairConnections, type StairShaftState } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { fogLevel, telegraphLink } from '../src/render/EffectsManager.js';
import { deckPose, hoseRoute } from '../src/world/BridgeRenderer.js';
import { isStaticNode, isZoneNode, panelPlacement } from '../src/world/CastleLoader.js';
import { pointOnSpline } from '../src/world/KeyFlightRenderer.js';
import { flightPose } from '../src/world/StairAnimator.js';
import { segmentHitsAabb } from '../src/util/math.js';
import { survivalMode } from './helpers.js';

describe('bridge and hose', () => {
  it('grows the deck from the near edge, as the asset manifest describes', () => {
    expect(deckPose(0)).toBeNull();
    expect(deckPose(50)).toEqual({ scaleZ: 0.5, z: 8.9 + 0.8 });
    expect(deckPose(100)).toEqual({ scaleZ: 1, z: 10.5 });
  });

  it('runs the hose through both vault doors and no wall', () => {
    const route = hoseRoute(CASTLE_DATA, { x: 2, y: 0.1, z: 8.3 }, defaultStairConnections(CASTLE_DATA.stairShafts));
    for (const { aabb } of CASTLE_DATA.doors) {
      expect(route.slice(1).some((point, index) => segmentHitsAabb(route[index]!, point, aabb) !== null)).toBe(true);
    }
    for (const { aabb } of CASTLE_DATA.walls) {
      expect(route.slice(1).every((point, index) => segmentHitsAabb(route[index]!, point, aabb) === null)).toBe(true);
    }
  });
});

describe('castle nodes', () => {
  it('hides zones and merges only what never moves', () => {
    const names = ['room_1_foyer', 'tunnel_4_vent_a', 'bridge_site', 'wall_phase_room_1_foyer__room_1_alcove'];
    expect(names.every(isZoneNode)).toBe(true);
    expect(names.some(isStaticNode)).toBe(false);
    expect(['col_wall_1_outer_01', 'vis_slab_2_05', 'cell_1_vault', 'faucet_socket'].every(isStaticNode)).toBe(true);
    for (const name of ['door_faucet_1', 'stair_shaft_west_north', 'prop_small_stool_1_4_-7']) {
      expect(isZoneNode(name) || isStaticNode(name)).toBe(false);
    }
  });

  it('mounts each puzzle panel on the wall beside its door, facing the players', () => {
    for (const door of CASTLE_DATA.doors) {
      const { position: [x, y, z], yaw } = panelPlacement(CASTLE_DATA, door.doorId)!;
      const wall = CASTLE_DATA.walls.find(({ aabb: { min, max } }) =>
        x > min[0] && x < max[0] && y > min[1] && y < max[1] && Math.abs(z - min[2]) < 0.02);
      expect(wall).toBeDefined();
      expect(x + 0.325).toBeLessThan(door.aabb.min[0]);
      expect(yaw).toBe(Math.PI);
    }
  });
});

describe('stairs, keys and effects', () => {
  const shaft = (extra: Partial<StairShaftState>): StairShaftState =>
    ({ id: 's', phase: 'idle', connection: [1, 2], nextConnection: null, progress: 0, ...extra });

  it('moves a flight between its landings at the speed of the server’s platform', () => {
    expect(flightPose(shaft({ connection: [3, 4] }), null, 0)).toEqual({ y: 8, sway: 0 });
    const shifting = shaft({ phase: 'shifting', connection: null, nextConnection: [3, 4], progress: 0.25 });
    expect(flightPose(shifting, [1, 2], 0)!.y).toBe(2);
    expect(flightPose({ ...shifting, progress: 1 }, [1, 2], 0)!.y).toBe(8);
    expect(flightPose(shaft({ connection: null }), null, 0)).toBeNull();
  });

  it('follows a key along its glimpse', () => {
    const points = [[0, 0, 0], [2, 0, 0], [2, 4, 0]] as const;
    expect(pointOnSpline(points, 0.25)).toEqual({ x: 1, y: 0, z: 0 });
    expect(pointOnSpline(points, 0.75)).toEqual({ x: 2, y: 2, z: 0 });
    expect(pointOnSpline(points, 7)).toEqual({ x: 2, y: 4, z: 0 });
  });

  it('finds the wall seam he is about to step through', () => {
    const link = CASTLE_DATA.wallPhaseLinks[0]!;
    expect(telegraphLink(CASTLE_DATA, { phaseTelegraph: { wallId: link.wallId, exitRoomId: link.toRoomId, progress: 0 } })).toBe(link);
    expect(telegraphLink(CASTLE_DATA, { phaseTelegraph: null })).toBeNull();
    const wall = CASTLE_DATA.walls.find(({ id }) => id === link.wallId)!;
    expect(Math.abs(aabbCenter(wall.aabb)[2] - link.position[2])).toBeLessThan(0.5);
  });

  it('fogs locked storeys fully and threatened ones lightly', () => {
    const mode = { ...survivalMode, mode: 'survival' as const, lockedStoreys: [5 as const], warningStorey: 1 as const };
    expect([fogLevel(mode, 5), fogLevel(mode, 1), fogLevel(mode, 3), fogLevel(null, 5)]).toEqual([1, 0.25, 0, 0]);
  });
});
