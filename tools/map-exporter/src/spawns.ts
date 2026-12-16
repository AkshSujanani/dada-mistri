import {
  MAX_PLAYERS, PLAYER_CAPSULE, STOREYS, aabbsOverlap, buildNavGraph, defaultStairConnections, reachableFrom,
  storeyFloorY,
  type Aabb, type CastleData, type CastleRoom, type CastleSpawns, type NavAgent, type SpawnPoint, type Vec3,
} from '@dada-mistri/shared';

const GRID = 1;
const CLEARANCE = PLAYER_CAPSULE.stand.radius + 0.1;
const ITEMS_PER_ROOM = 3;

/** Survivors start at least this far from walls and furniture where a room has the space. */
const OPEN_FLOOR = 2;

interface ClearPoint {
  position: Vec3;
  /** Distance over the floor to the nearest obstacle at body height. */
  clearance: number;
}

/** Clear standing points in a room, on a grid. */
function clearPoints(castle: Omit<CastleData, 'spawns'>, room: CastleRoom): ClearPoint[] {
  const floorY = storeyFloorY(room.storey);
  const [bottom, top] = [floorY + 0.05, floorY + PLAYER_CAPSULE.stand.height];
  const obstacles: Aabb[] = [
    castle.walls, castle.tunnels, castle.stairShafts, castle.props, castle.doors, castle.cells,
    [castle.faucetSocket, castle.bridgeSite],
  ].flat().map(({ aabb }) => aabb).filter(({ min, max }) => min[1] < top && max[1] > bottom);

  const points: ClearPoint[] = [];
  // Stay a full body width inside the room, so a point never sits in a doorway between two rooms.
  const [minX, minZ] = [room.aabb.min[0] + CLEARANCE, room.aabb.min[2] + CLEARANCE];
  const [maxX, maxZ] = [room.aabb.max[0] - CLEARANCE, room.aabb.max[2] - CLEARANCE];
  for (let x = Math.ceil(minX / GRID) * GRID; x <= maxX; x += GRID) {
    for (let z = Math.ceil(minZ / GRID) * GRID; z <= maxZ; z += GRID) {
      const standing: Aabb = { min: [x - CLEARANCE, bottom, z - CLEARANCE], max: [x + CLEARANCE, top, z + CLEARANCE] };
      if (obstacles.some((box) => aabbsOverlap(box, standing))) continue;
      const clearance = Math.min(...obstacles.map(({ min, max }) =>
        Math.hypot(Math.max(min[0] - x, x - max[0], 0), Math.max(min[2] - z, z - max[2], 0))));
      points.push({ position: [x + 0, floorY, z + 0], clearance });
    }
  }
  return points;
}

/** Farthest-point ordering, starting from the first point, so that early points are far apart. */
function spreadOut(points: readonly ClearPoint[]): Vec3[] {
  const candidates = points.map(({ position }) => position);
  const ordered: Vec3[] = [];
  while (candidates.length > 0) {
    const spread = candidates.map((point) =>
      Math.min(...ordered.map((chosen) => Math.hypot(point[0] - chosen[0], point[2] - chosen[2])), Infinity));
    ordered.push(...candidates.splice(spread.indexOf(Math.max(...spread)), 1));
  }
  return ordered;
}

/** Open floor first, spread out from its clearest point. Tighter spots follow, the clearest first. */
function openFloorFirst(points: readonly ClearPoint[]): Vec3[] {
  const byClearance = [...points].sort((a, b) => b.clearance - a.clearance);
  const isOpen = ({ clearance }: ClearPoint): boolean => clearance >= OPEN_FLOOR;
  return [
    ...spreadOut(byClearance.filter(isOpen)),
    ...byClearance.filter((point) => !isOpen(point)).map(({ position }) => position),
  ];
}

/** The largest set of rooms that `agent` can walk between while both faucet doors are shut. */
function openRooms(castle: CastleData, agent: NavAgent): Set<string> {
  const graph = buildNavGraph(castle, { agent, stairConnections: defaultStairConnections(castle.stairShafts) });
  return castle.rooms
    .map((room) => reachableFrom(graph, room.id))
    .reduce((largest, reached) => (reached.size > largest.size ? reached : largest), new Set<string>());
}

/** Derives every spawn list from the geometry, since the .glb contract has no spawn markers. */
export function generateSpawns(geometry: Omit<CastleData, 'spawns'>): CastleSpawns {
  const castle: CastleData = { ...geometry, spawns: { players: [], dada: [], keys: [], items: [] } };
  const reachable = openRooms(castle, 'survivor');
  const heavyReachable = openRooms(castle, 'survivor_heavy_cargo');
  const rooms = castle.rooms
    .filter((room) => reachable.has(room.id))
    .map((room) => {
      const points = clearPoints(geometry, room);
      return { room, points: spreadOut(points), starts: openFloorFirst(points) };
    });

  const toSpawn = (room: CastleRoom, position: Vec3): SpawnPoint => ({ storey: room.storey, roomId: room.id, position });

  const players = STOREYS.flatMap((storey) => {
    // Take turns between rooms so that a storey's survivors start spread out.
    const onStorey = rooms.filter(({ room }) => room.storey === storey);
    const rounds = Math.max(0, ...onStorey.map(({ starts }) => starts.length));
    const spawns: SpawnPoint[] = [];
    for (let round = 0; round < rounds && spawns.length < MAX_PLAYERS; round += 1) {
      for (const { room, starts } of onStorey) {
        const point = starts[round];
        if (point && spawns.length < MAX_PLAYERS) spawns.push(toSpawn(room, point));
      }
    }
    return spawns;
  });

  return {
    players,
    dada: rooms.flatMap(({ room, points }) => points.slice(-1).map((point) => toSpawn(room, point))),
    keys: rooms.flatMap(({ room, points }) => points.slice(0, 1).map((point) => toSpawn(room, point))),
    items: rooms.flatMap(({ room, points }) => points.slice(1, 1 + ITEMS_PER_ROOM).map((point) => ({
      ...toSpawn(room, point),
      allowsHeavyCargo: heavyReachable.has(room.id),
    }))),
  };
}
