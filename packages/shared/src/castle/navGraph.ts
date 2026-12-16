import { PLAYER_CAPSULE } from '../constants/physics.js';
import type { Storey, StoreyPair } from '../types/entities.js';
import type { DoorId } from '../types/modes.js';
import { aabbCenter, aabbContains, aabbsOverlap, storeyFloorY, storeyFromY } from './geometry.js';
import { STOREYS, type Aabb, type CastleData, type CastleRoom, type CastleStairShaft, type CastleTunnel, type Vec3 } from './types.js';

// ---------------------------------------------------------------------------------------------
// Storey connectivity (INV-09)
// ---------------------------------------------------------------------------------------------

/**
 * True when every non-locked storey can reach every other one by stairs without passing through
 * a locked storey. Reject any stair shift for which this is false (INV-09).
 *
 * `shaftConnections` is the flight each shaft would hold; null entries are shafts out of service.
 */
export function areActiveStoreysConnected(
  shaftConnections: Iterable<StoreyPair | null>,
  lockedStoreys: Iterable<Storey> = [],
): boolean {
  const locked = new Set(lockedStoreys);
  const open = STOREYS.filter((storey) => !locked.has(storey));
  const start = open[0];
  if (start === undefined) return true;

  const flights = [...shaftConnections].filter(
    (pair): pair is StoreyPair => pair !== null && !locked.has(pair[0]) && !locked.has(pair[1]),
  );
  const reached = new Set<Storey>([start]);
  const queue: Storey[] = [start];
  for (let storey = queue.shift(); storey !== undefined; storey = queue.shift()) {
    for (const [lower, upper] of flights) {
      const next = lower === storey ? upper : upper === storey ? lower : null;
      if (next !== null && !reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached.size === open.length;
}

/**
 * Picks one flight per shaft so that together they cover as many distinct flights as possible.
 * For any castle that passes validation the result connects all five storeys, which makes it a
 * safe state to start a match in.
 */
export function defaultStairConnections(
  shafts: readonly Pick<CastleStairShaft, 'id' | 'connections'>[],
): Map<string, StoreyPair> {
  const flightKey = (pair: StoreyPair): string => pair.join('-');
  const shaftByFlight = new Map<string, number>();

  // Bipartite matching: a shaft may take a flight if its current owner can move to another one.
  const assign = (shaftIndex: number, visited: Set<string>): boolean => {
    for (const pair of shafts[shaftIndex]!.connections) {
      const key = flightKey(pair);
      if (visited.has(key)) continue;
      visited.add(key);
      const owner = shaftByFlight.get(key);
      if (owner === undefined || assign(owner, visited)) {
        shaftByFlight.set(key, shaftIndex);
        return true;
      }
    }
    return false;
  };
  shafts.forEach((_, index) => assign(index, new Set()));

  const result = new Map<string, StoreyPair>();
  shafts.forEach((shaft, index) => {
    const matched = shaft.connections.find((pair) => shaftByFlight.get(flightKey(pair)) === index);
    const flight = matched ?? shaft.connections[0];
    if (flight) result.set(shaft.id, flight);
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Room and tunnel adjacency
// ---------------------------------------------------------------------------------------------

export interface Doorway {
  roomA: string;
  roomB: string;
  /** Floor point in the middle of the opening. */
  position: Vec3;
  width: number;
  /** The locked door standing in this opening, if any. */
  doorId: DoorId | null;
}

/** Rooms further apart than this are separated by masonry, not by a doorway. */
const MAX_WALL_THICKNESS = 1;
const WALL_PROBE = 0.3;
const MIN_DOORWAY_WIDTH = PLAYER_CAPSULE.stand.radius * 2 + 0.05;

function doorwaysAcross(castle: CastleData, a: CastleRoom, b: CastleRoom, axis: 0 | 2): Doorway[] {
  const along = axis === 0 ? 2 : 0;
  const gap = b.aabb.min[axis] - a.aabb.max[axis];
  if (gap > MAX_WALL_THICKNESS || gap < -WALL_PROBE) return [];
  const start = Math.max(a.aabb.min[along], b.aabb.min[along]);
  const end = Math.min(a.aabb.max[along], b.aabb.max[along]);
  if (end - start < MIN_DOORWAY_WIDTH) return [];

  const floorY = storeyFloorY(a.storey);
  const box = (from: number, to: number): Aabb => {
    const near = Math.min(a.aabb.max[axis], b.aabb.min[axis]) - WALL_PROBE;
    const far = Math.max(a.aabb.max[axis], b.aabb.min[axis]) + WALL_PROBE;
    const low = floorY + 0.1;
    const high = floorY + PLAYER_CAPSULE.stand.height;
    return axis === 0
      ? { min: [near, low, from], max: [far, high, to] }
      : { min: [from, low, near], max: [to, high, far] };
  };

  const blockers = castle.walls
    .filter((wall) => aabbsOverlap(wall.aabb, box(start, end)))
    .map((wall) => [wall.aabb.min[along], wall.aabb.max[along]] as const)
    .sort((left, right) => left[0] - right[0]);

  const doorways: Doorway[] = [];
  const addOpening = (from: number, to: number): void => {
    if (to - from < MIN_DOORWAY_WIDTH) return;
    const door = castle.doors.find((candidate) => aabbsOverlap(candidate.aabb, box(from, to)));
    const middle = (from + to) / 2;
    const plane = (a.aabb.max[axis] + b.aabb.min[axis]) / 2;
    doorways.push({
      roomA: a.id,
      roomB: b.id,
      position: axis === 0 ? [plane, floorY, middle] : [middle, floorY, plane],
      width: to - from,
      doorId: door?.doorId ?? null,
    });
  };
  let cursor = start;
  for (const [from, to] of blockers) {
    addOpening(cursor, from);
    cursor = Math.max(cursor, to);
  }
  addOpening(cursor, end);
  return doorways;
}

/** Finds every walkable opening between neighbouring rooms by looking for gaps in the walls. */
export function findDoorways(castle: CastleData): Doorway[] {
  const doorways: Doorway[] = [];
  for (const a of castle.rooms) {
    for (const b of castle.rooms) {
      if (a === b || a.storey !== b.storey) continue;
      // Each unordered pair is seen twice; only the order with `a` on the min side has a gap.
      doorways.push(...doorwaysAcross(castle, a, b, 0), ...doorwaysAcross(castle, a, b, 2));
    }
  }
  return doorways;
}

const TUNNEL_MOUTH_REACH = 0.3;

/** The two end faces of a tunnel, extended slightly outwards. Square tunnels open on all sides. */
function tunnelMouths({ aabb: { min, max } }: Pick<CastleTunnel, 'aabb'>): Aabb[] {
  const reach = TUNNEL_MOUTH_REACH;
  const lengthX = max[0] - min[0];
  const lengthZ = max[2] - min[2];
  const mouths: Aabb[] = [];
  if (lengthX >= lengthZ - 0.01) {
    mouths.push({ min: [min[0] - reach, min[1], min[2]], max: [min[0], max[1], max[2]] });
    mouths.push({ min: [max[0], min[1], min[2]], max: [max[0] + reach, max[1], max[2]] });
  }
  if (lengthZ >= lengthX - 0.01) {
    mouths.push({ min: [min[0], min[1], min[2] - reach], max: [max[0], max[1], min[2]] });
    mouths.push({ min: [min[0], min[1], max[2]], max: [max[0], max[1], max[2] + reach] });
  }
  return mouths;
}

/** Ids of the rooms and tunnels that an end of `tunnel` opens onto. */
export function findTunnelConnections(
  tunnel: Pick<CastleTunnel, 'id' | 'storey' | 'aabb'>,
  rooms: readonly CastleRoom[],
  tunnels: readonly Pick<CastleTunnel, 'id' | 'storey' | 'aabb'>[],
): string[] {
  const mouths = tunnelMouths(tunnel);
  const opensOnto = (box: Aabb): boolean => mouths.some((mouth) => aabbsOverlap(mouth, box));
  return [
    ...rooms.filter((room) => room.storey === tunnel.storey && opensOnto(room.aabb)),
    ...tunnels.filter((other) => other.id !== tunnel.id && other.storey === tunnel.storey
      && (opensOnto(other.aabb) || tunnelMouths(other).some((mouth) => aabbsOverlap(mouth, tunnel.aabb)))),
  ].map(({ id }) => id);
}

/**
 * The room containing a point. Where rooms overlap, the first in castle order wins. A point exactly
 * on a floor belongs to the storey standing on it, never to the room whose ceiling it touches.
 */
export function findRoomAt(castle: Pick<CastleData, 'rooms'>, [x, y, z]: Vec3): CastleRoom | null {
  const storey = storeyFromY(y);
  // `storeyFromY` forgives feet that are a hair below the floor, so the room has to as well.
  const point: Vec3 = [x, Math.max(y, storeyFloorY(storey)), z];
  return castle.rooms.find((room) => room.storey === storey && aabbContains(room.aabb, point, 0.01)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Wall phasing (INV-05)
// ---------------------------------------------------------------------------------------------

/** True only for rooms. Tunnels and unknown ids are never valid (INV-05). */
export function isValidWallPhaseTarget(castle: Pick<CastleData, 'rooms' | 'tunnels'>, targetId: string): boolean {
  return castle.rooms.some((room) => room.id === targetId)
    && !castle.tunnels.some((tunnel) => tunnel.id === targetId);
}

/** Links Dada Mistri may take out of a room. Skips any link that touches a tunnel (INV-05). */
export function wallPhaseLinksFrom(castle: CastleData, fromRoomId: string): CastleData['wallPhaseLinks'] {
  return castle.wallPhaseLinks.filter((link) => link.fromRoomId === fromRoomId
    && isValidWallPhaseTarget(castle, link.fromRoomId)
    && isValidWallPhaseTarget(castle, link.toRoomId));
}

// ---------------------------------------------------------------------------------------------
// Graph and search
// ---------------------------------------------------------------------------------------------

export type NavAgent = 'survivor' | 'survivor_heavy_cargo' | 'dada';
export type NavEdgeKind = 'doorway' | 'tunnel' | 'stairs' | 'wall_phase';

export interface NavEdge {
  to: string;
  kind: NavEdgeKind;
  /** Shaft, tunnel or wall-phase link used, or null for a plain doorway. */
  viaId: string | null;
  /** Points to walk through, in order, between the two nodes. */
  waypoints: Vec3[];
  cost: number;
}

export interface NavNode {
  id: string;
  storey: Storey;
  /** Floor point at the middle of the room or tunnel. */
  center: Vec3;
  edges: NavEdge[];
}

export type NavGraph = ReadonlyMap<string, NavNode>;

export interface NavGraphOptions {
  agent: NavAgent;
  /** Current flight of each shaft, by shaft id. Shafts that are missing or null are impassable. */
  stairConnections: ReadonlyMap<string, StoreyPair | null>;
  /** Faucet doors that are still shut. Both by default. */
  closedDoors?: readonly DoorId[];
  lockedStoreys?: readonly Storey[];
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Foot and head of a flight, on the floors of its lower and upper storey. */
export function stairFlightEnds(shaft: CastleStairShaft, [lower, upper]: StoreyPair): [foot: Vec3, head: Vec3] {
  const { min, max } = shaft.aabb;
  const [x, , z] = aabbCenter(shaft.aabb);
  return shaft.axis === 'x'
    ? [[min[0], storeyFloorY(lower), z], [max[0], storeyFloorY(upper), z]]
    : [[x, storeyFloorY(lower), min[2]], [x, storeyFloorY(upper), max[2]]];
}

/**
 * Builds the room-level graph one kind of agent can use right now. Only plain survivors get tunnel
 * nodes (INV-05, INV-06); only Dada Mistri gets wall-phase edges. Locked storeys are left out.
 */
export function buildNavGraph(castle: CastleData, options: NavGraphOptions): NavGraph {
  const closedDoors = new Set<DoorId>(options.closedDoors ?? ['door_1', 'door_2']);
  const locked = new Set(options.lockedStoreys);
  const usesTunnels = options.agent === 'survivor';
  const graph = new Map<string, NavNode>();

  for (const { id, storey, aabb } of [...castle.rooms, ...(usesTunnels ? castle.tunnels : [])]) {
    if (locked.has(storey)) continue;
    const [x, , z] = aabbCenter(aabb);
    graph.set(id, { id, storey, center: [x, storeyFloorY(storey), z], edges: [] });
  }

  const addEdge = (fromId: string, toId: string, kind: NavEdgeKind, viaId: string | null, waypoints: Vec3[]): void => {
    const from = graph.get(fromId);
    const to = graph.get(toId);
    if (!from || !to) return;
    const path = [from.center, ...waypoints, to.center];
    const cost = path.slice(1).reduce((sum, point, index) => sum + distance(path[index]!, point), 0);
    from.edges.push({ to: toId, kind, viaId, waypoints, cost });
  };
  const addTwoWay = (a: string, b: string, kind: NavEdgeKind, viaId: string | null, waypoints: Vec3[]): void => {
    addEdge(a, b, kind, viaId, waypoints);
    addEdge(b, a, kind, viaId, [...waypoints].reverse());
  };

  for (const doorway of findDoorways(castle)) {
    if (doorway.doorId !== null && closedDoors.has(doorway.doorId)) continue;
    addTwoWay(doorway.roomA, doorway.roomB, 'doorway', null, [doorway.position]);
  }

  for (const shaft of castle.stairShafts) {
    const flight = options.stairConnections.get(shaft.id);
    if (!flight) continue;
    const roomOn = (storey: Storey) => shaft.landings.find((landing) => landing.storey === storey)?.roomId;
    const lowerRoom = roomOn(flight[0]);
    const upperRoom = roomOn(flight[1]);
    if (lowerRoom && upperRoom) addTwoWay(lowerRoom, upperRoom, 'stairs', shaft.id, stairFlightEnds(shaft, flight));
  }

  if (usesTunnels) {
    const tunnelIds = new Set(castle.tunnels.map(({ id }) => id));
    for (const tunnel of castle.tunnels) {
      for (const otherId of tunnel.connects) {
        addEdge(tunnel.id, otherId, 'tunnel', tunnel.id, []);
        // The other tunnel of a tunnel-to-tunnel joint adds its own direction.
        if (!tunnelIds.has(otherId)) addEdge(otherId, tunnel.id, 'tunnel', tunnel.id, []);
      }
    }
  }

  if (options.agent === 'dada') {
    for (const room of castle.rooms) {
      for (const link of wallPhaseLinksFrom(castle, room.id)) {
        addEdge(link.fromRoomId, link.toRoomId, 'wall_phase', link.id, [link.position]);
      }
    }
  }
  return graph;
}

/** Breadth-first search: every node id reachable from `startId`, including itself. */
export function reachableFrom(graph: NavGraph, startId: string): Set<string> {
  const reached = new Set<string>();
  if (!graph.has(startId)) return reached;
  reached.add(startId);
  // A Set iterates over entries added during the loop, so it doubles as the queue.
  for (const id of reached) {
    for (const edge of graph.get(id)!.edges) reached.add(edge.to);
  }
  return reached;
}

export interface NavPath {
  nodeIds: string[];
  /** `edges[i]` leads from `nodeIds[i]` to `nodeIds[i + 1]`. */
  edges: NavEdge[];
  cost: number;
}

/** A* shortest path by walking distance, or null when the goal cannot be reached. */
export function findPath(graph: NavGraph, startId: string, goalId: string): NavPath | null {
  const start = graph.get(startId);
  const goal = graph.get(goalId);
  if (!start || !goal) return null;

  const best = new Map<string, number>([[startId, 0]]);
  const cameFrom = new Map<string, { from: string; edge: NavEdge }>();
  const open = new Set<string>([startId]);
  const estimate = (id: string): number => best.get(id)! + distance(graph.get(id)!.center, goal.center);

  while (open.size > 0) {
    let current = '';
    let lowest = Infinity;
    for (const id of open) {
      const total = estimate(id);
      if (total < lowest) {
        lowest = total;
        current = id;
      }
    }
    if (current === goalId) break;
    open.delete(current);
    for (const edge of graph.get(current)!.edges) {
      const cost = best.get(current)! + edge.cost;
      if (cost < (best.get(edge.to) ?? Infinity)) {
        best.set(edge.to, cost);
        cameFrom.set(edge.to, { from: current, edge });
        open.add(edge.to);
      }
    }
  }

  const cost = best.get(goalId);
  if (cost === undefined) return null;
  const nodeIds = [goalId];
  const edges: NavEdge[] = [];
  for (let step = cameFrom.get(goalId); step; step = cameFrom.get(step.from)) {
    nodeIds.unshift(step.from);
    edges.unshift(step.edge);
  }
  return { nodeIds, edges, cost };
}
