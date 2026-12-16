import { describe, expect, it } from 'vitest';
import {
  CASTLE_DATA, STOREYS, aabbCenter, areActiveStoreysConnected, buildNavGraph, defaultStairConnections, findDoorways,
  findPath, findRoomAt, isValidWallPhaseTarget, reachableFrom, storeyFloorY, wallPhaseLinksFrom,
  type CastleData, type DoorId, type Storey, type StoreyPair,
} from '../src/index.js';

/** Small seeded generator (mulberry32) so failures can be reproduced. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Independent check: merge storeys into groups and count the groups. */
function isConnectedByUnion(pairs: Iterable<StoreyPair>, locked: readonly Storey[]): boolean {
  const group = new Map(STOREYS.filter((storey) => !locked.includes(storey)).map((storey) => [storey, storey as number]));
  for (const [a, b] of pairs) {
    const [groupA, groupB] = [group.get(a), group.get(b)];
    if (groupA === undefined || groupB === undefined) continue;
    for (const [storey, current] of group) if (current === groupB) group.set(storey, groupA);
  }
  return new Set(group.values()).size <= 1;
}

const stairConnections = defaultStairConnections(CASTLE_DATA.stairShafts);

/** The castle with every doorway of the alcove bricked up, so that only its crawl tunnel is left. */
const hiddenAlcove: CastleData = {
  ...CASTLE_DATA,
  walls: [
    ...CASTLE_DATA.walls,
    ...findDoorways(CASTLE_DATA)
      .filter(({ roomA, roomB }) => [roomA, roomB].includes('room_1_alcove'))
      .map(({ position: [x, y, z] }, index) => ({
        id: `col_wall_1_plug_${index}`, storey: 1 as const,
        aabb: { min: [x - 1.15, y, z - 1.15] as const, max: [x + 1.15, y + 3.75, z + 1.15] as const },
      })),
  ],
};

describe('areActiveStoreysConnected (INV-09)', () => {
  it('needs a chain through every open storey', () => {
    expect(areActiveStoreysConnected([[1, 2], [2, 3], [3, 4], [4, 5]])).toBe(true);
    expect(areActiveStoreysConnected([[1, 2], [2, 3], [4, 5], null])).toBe(false);
    expect(areActiveStoreysConnected([])).toBe(false);
  });

  it('ignores locked storeys and does not route through them', () => {
    expect(areActiveStoreysConnected([[2, 3], [3, 4]], [1, 5])).toBe(true);
    expect(areActiveStoreysConnected([[1, 2], [2, 3], [3, 4], [4, 5]], [3])).toBe(false);
    expect(areActiveStoreysConnected([], [1, 2, 4, 5])).toBe(true);
  });

  it('keeps every open room reachable across 1,000 randomized stair shifts', () => {
    const random = seededRandom(20_240_613);
    const shafts = CASTLE_DATA.stairShafts;
    const lockdownStages: Storey[][] = [[], [5], [5, 1], [5, 1, 4], [5, 1, 4, 2]];
    let current = new Map(stairConnections);
    const counts = { accepted: 0, rejected: 0 };

    for (let shift = 0; shift < 1000; shift += 1) {
      const lockedStoreys = lockdownStages[Math.floor(shift / 200)]!;
      const candidate = new Map(current);
      for (const shaft of shafts) {
        if (random() < 0.5) candidate.set(shaft.id, shaft.connections[Math.floor(random() * shaft.connections.length)]!);
      }
      const accepted = areActiveStoreysConnected(candidate.values(), lockedStoreys);
      expect(accepted).toBe(isConnectedByUnion(candidate.values(), lockedStoreys));
      counts[accepted ? 'accepted' : 'rejected'] += 1;
      if (accepted) current = candidate;

      // Whatever the gate did, survivors can still walk to every room on every open storey.
      const graph = buildNavGraph(CASTLE_DATA, { agent: 'survivor', stairConnections: current, closedDoors: [], lockedStoreys });
      const openRooms = CASTLE_DATA.rooms.filter((room) => !lockedStoreys.includes(room.storey));
      const reached = reachableFrom(graph, openRooms[0]!.id);
      expect(openRooms.filter((room) => !reached.has(room.id))).toEqual([]);
    }
    expect(counts.accepted).toBeGreaterThan(100);
    expect(counts.rejected).toBeGreaterThan(100);
  });
});

describe('defaultStairConnections', () => {
  it('reassigns earlier shafts so that every flight is covered', () => {
    const connections = defaultStairConnections([
      { id: 'a', connections: [[1, 2], [4, 5]] },
      { id: 'b', connections: [[1, 2], [2, 3]] },
      { id: 'c', connections: [[2, 3], [3, 4]] },
      { id: 'd', connections: [[1, 2]] },
    ]);
    expect(areActiveStoreysConnected(connections.values())).toBe(true);
  });
});

describe('findRoomAt', () => {
  it('puts feet exactly on a floor in the room above it, not in the one below', () => {
    for (const room of CASTLE_DATA.rooms) {
      const [x, , z] = aabbCenter(room.aabb);
      expect(findRoomAt(CASTLE_DATA, [x, storeyFloorY(room.storey), z])?.id).toBe(room.id);
    }
  });

  it('does so even where the ceiling below touches the floor', () => {
    // Full-height rooms, listed from the bottom up: the case that used to pick the storey below.
    const rooms = CASTLE_DATA.rooms.map((room) => {
      const floorY = storeyFloorY(room.storey);
      const { min, max } = room.aabb;
      return { ...room, aabb: { min: [min[0], floorY, min[2]] as const, max: [max[0], floorY + 4, max[2]] as const } };
    });
    for (const room of rooms) {
      const [x, , z] = aabbCenter(room.aabb);
      for (const height of [-0.04, 0, 0.005, 2, 3.9]) {
        expect(findRoomAt({ rooms }, [x, storeyFloorY(room.storey) + height, z])?.id, `${room.id} + ${height}`).toBe(room.id);
      }
    }
  });

  it('does not fall back to the room below a spot without a room', () => {
    const withoutDining = { rooms: CASTLE_DATA.rooms.filter(({ id }) => id !== 'room_2_dining') };
    expect(findRoomAt(withoutDining, [0, 4, 0])).toBeNull();
    expect(findRoomAt(CASTLE_DATA, [0, 0, 100])).toBeNull();
  });
});

describe('room adjacency', () => {
  it('finds doorways from wall gaps and marks the locked ones', () => {
    const doorways = findDoorways(CASTLE_DATA);
    const between = (a: string, b: string) => doorways.filter(({ roomA, roomB }) => [roomA, roomB].sort().join() === [a, b].sort().join());
    expect(between('room_1_foyer', 'room_1_courtyard')).toMatchObject([{ doorId: null, position: [0, 0, 2] }]);
    expect(between('room_1_foyer', 'room_1_antechamber')).toMatchObject([{ doorId: 'door_1' }]);
    expect(between('room_1_antechamber', 'room_1_faucet_vault')).toMatchObject([{ doorId: 'door_2' }]);
    // Also joined by a tunnel, which is too low to be a second doorway.
    expect(between('room_1_alcove', 'room_1_courtyard')).toMatchObject([{ doorId: null, position: [-6, 0, 4] }]);
  });

  it('seals the faucet vault until both doors are open', () => {
    const canReachVault = (closedDoors: Array<'door_1' | 'door_2'>): boolean => reachableFrom(
      buildNavGraph(CASTLE_DATA, { agent: 'survivor', stairConnections, closedDoors }), 'room_1_courtyard',
    ).has('room_1_faucet_vault');
    expect(canReachVault(['door_1', 'door_2'])).toBe(false);
    expect(canReachVault(['door_2'])).toBe(false);
    expect(canReachVault(['door_1'])).toBe(false);
    expect(canReachVault([])).toBe(true);
  });

  it('keeps heavy cargo out of tunnels, so hidden rooms are closed to it (INV-06)', () => {
    const graph = buildNavGraph(hiddenAlcove, { agent: 'survivor_heavy_cargo', stairConnections });
    expect([...graph.keys()].filter((id) => id.startsWith('tunnel_'))).toEqual([]);
    expect(reachableFrom(graph, 'room_1_courtyard').has('room_1_alcove')).toBe(false);
    const lightGraph = buildNavGraph(hiddenAlcove, { agent: 'survivor', stairConnections });
    expect(reachableFrom(lightGraph, 'room_1_courtyard').has('room_1_alcove')).toBe(true);
  });
});

describe('findPath', () => {
  it('returns the cheapest route with usable waypoints', () => {
    const graph = buildNavGraph(CASTLE_DATA, { agent: 'survivor', stairConnections });
    // The tunnel is the straight line between these two; the doorway is a detour.
    const path = findPath(graph, 'room_1_alcove', 'room_1_courtyard')!;
    expect(path.nodeIds).toEqual(['room_1_alcove', 'tunnel_1_crypt_bypass', 'room_1_courtyard']);

    const upstairs = findPath(graph, 'room_1_courtyard', 'room_5_attic_west')!;
    expect(upstairs.edges.filter((edge) => edge.kind === 'stairs')).toHaveLength(4);
    expect(upstairs.cost).toBeCloseTo(upstairs.edges.reduce((sum, edge) => sum + edge.cost, 0));
  });

  it('returns null when there is no route', () => {
    const graph = buildNavGraph(CASTLE_DATA, { agent: 'survivor', stairConnections: new Map() });
    expect(findPath(graph, 'room_1_courtyard', 'room_5_attic_west')).toBeNull();
    expect(findPath(graph, 'room_1_courtyard', 'nowhere')).toBeNull();
  });
});

describe('Dada Mistri never enters tunnels (INV-05)', () => {
  it('accepts only rooms as wall-phase targets', () => {
    for (const room of CASTLE_DATA.rooms) expect(isValidWallPhaseTarget(CASTLE_DATA, room.id)).toBe(true);
    for (const tunnel of CASTLE_DATA.tunnels) expect(isValidWallPhaseTarget(CASTLE_DATA, tunnel.id)).toBe(false);
    expect(isValidWallPhaseTarget(CASTLE_DATA, 'nowhere')).toBe(false);
  });

  it('gives him a graph that covers every room anybody can be in, and no tunnel', () => {
    const reachedWith = (closedDoors: DoorId[]): string[] =>
      [...reachableFrom(buildNavGraph(CASTLE_DATA, { agent: 'dada', stairConnections, closedDoors }), 'room_1_courtyard')].sort();
    const rooms = CASTLE_DATA.rooms.map(({ id }) => id).sort();
    for (const closedDoors of [['door_2'], ['door_1'], []] as DoorId[][]) expect(reachedWith(closedDoors)).toEqual(rooms);
    // Between two shut doors there is nobody to catch, and no wall-phase link leads there.
    expect(reachedWith(['door_1', 'door_2'])).toEqual(rooms.filter((id) => id !== 'room_1_antechamber'));
  });

  it('drops a tunnel link even if one gets into the data', () => {
    const tunnel = CASTLE_DATA.tunnels[0]!;
    const from = 'room_1_courtyard';
    const corrupted: CastleData = {
      ...CASTLE_DATA,
      wallPhaseLinks: [
        ...CASTLE_DATA.wallPhaseLinks,
        { id: 'bad', fromRoomId: from, toRoomId: tunnel.id, wallId: 'x', position: [0, 0, 0] },
      ],
    };
    expect(wallPhaseLinksFrom(corrupted, from).map(({ id }) => id)).not.toContain('bad');
    expect(wallPhaseLinksFrom(corrupted, from).length).toBeGreaterThan(0);
  });
});
