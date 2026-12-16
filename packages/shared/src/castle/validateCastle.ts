import { MAX_PLAYERS } from '../constants/room.js';
import { CRAWL_TUNNEL_MAX_HEIGHT } from '../constants/physics.js';
import { aabbCenter, aabbContains, aabbsOverlap, storeyFromY } from './geometry.js';
import { areActiveStoreysConnected, defaultStairConnections } from './navGraph.js';
import { CASTLE_BOUNDS, STOREYS, type Aabb, type CastleData } from './types.js';

const TOLERANCE = 1e-3;
/** Outer walls may stand outside the playable footprint by up to this much. */
const BOUNDS_MARGIN = 1;
/** A shorter flight would rise too steeply for the character controller to climb. */
const MIN_STAIR_RUN = 2;

function formatBox({ min, max }: Aabb): string {
  return `[${min.join(', ')}] to [${max.join(', ')}]`;
}

/**
 * Checks a castle against the authoring contract in ARCHITECTURE.md section 7.
 * Returns one message per problem, so an empty list means the castle is valid.
 */
export function validateCastle(castle: CastleData): string[] {
  const issues: string[] = [];
  const roomIds = new Set(castle.rooms.map(({ id }) => id));
  const tunnelIds = new Set(castle.tunnels.map(({ id }) => id));

  const volumes = [
    ...castle.walls, ...castle.rooms, ...castle.tunnels, ...castle.props, ...castle.doors,
    ...castle.cells, castle.faucetSocket, castle.bridgeSite,
  ];

  const seen = new Set<string>();
  for (const { id } of [...volumes, ...castle.stairShafts, ...castle.wallPhaseLinks]) {
    if (seen.has(id)) issues.push(`${id}: duplicate node name`);
    seen.add(id);
  }

  for (const { id, storey, aabb } of volumes) {
    const actual = storeyFromY(aabbCenter(aabb)[1]);
    if (actual !== storey) issues.push(`${id}: belongs to storey ${storey} but sits on storey ${actual}`);
  }
  for (const { id, storey } of [castle.faucetSocket, castle.bridgeSite]) {
    if (storey !== 1) issues.push(`${id}: must be on storey 1 but is on storey ${storey}`);
  }
  for (const { id, aabb } of [...volumes, ...castle.stairShafts]) {
    const inside = [0, 1, 2].every((axis) => aabb.min[axis]! >= CASTLE_BOUNDS.min[axis]! - BOUNDS_MARGIN
      && aabb.max[axis]! <= CASTLE_BOUNDS.max[axis]! + BOUNDS_MARGIN);
    if (!inside) issues.push(`${id}: ${formatBox(aabb)} is outside the castle footprint ${formatBox(CASTLE_BOUNDS)}`);
  }

  for (const storey of STOREYS) {
    if (!castle.rooms.some((room) => room.storey === storey)) issues.push(`storey ${storey}: has no rooms`);
    const starts = castle.spawns.players.filter((spawn) => spawn.storey === storey).length;
    if (starts < MAX_PLAYERS) {
      issues.push(`storey ${storey}: has clear floor for only ${starts} of ${MAX_PLAYERS} player spawns`);
    }
  }

  for (const tunnel of castle.tunnels) {
    const height = tunnel.aabb.max[1] - tunnel.aabb.min[1];
    if (height > CRAWL_TUNNEL_MAX_HEIGHT + TOLERANCE) {
      issues.push(`${tunnel.id}: height ${height.toFixed(2)}m exceeds ${CRAWL_TUNNEL_MAX_HEIGHT}m (INV-05)`);
    }
    if (tunnel.connects.length === 0) issues.push(`${tunnel.id}: neither end opens onto a room or tunnel`);
    for (const wall of castle.walls) {
      if (aabbsOverlap(wall.aabb, tunnel.aabb, 0.05)) {
        issues.push(`${tunnel.id}: blocked by ${wall.id}; split the wall into boxes around the opening`);
      }
    }
  }

  for (const link of castle.wallPhaseLinks) {
    for (const endpoint of [link.fromRoomId, link.toRoomId]) {
      if (tunnelIds.has(endpoint)) {
        issues.push(`${link.id}: endpoint ${endpoint} is a tunnel, which Dada Mistri can never enter (INV-05)`);
      } else if (!roomIds.has(endpoint)) {
        issues.push(`${link.id}: endpoint ${endpoint} is not a room`);
      }
    }
  }

  for (const shaft of castle.stairShafts) {
    const axis = shaft.axis === 'x' ? 0 : 2;
    const run = shaft.aabb.max[axis] - shaft.aabb.min[axis];
    if (run < MIN_STAIR_RUN) issues.push(`${shaft.id}: ${run.toFixed(2)}m run is shorter than ${MIN_STAIR_RUN}m`);
    if (shaft.connections.length === 0) issues.push(`${shaft.id}: spans fewer than two storey floors`);
    for (const landing of shaft.landings) {
      if (!roomIds.has(landing.roomId)) issues.push(`${shaft.id}: no room around its storey ${landing.storey} landing`);
    }
  }
  if (!areActiveStoreysConnected(defaultStairConnections(castle.stairShafts).values())) {
    issues.push('stair shafts: no choice of one flight per shaft connects all five storeys (INV-09)');
  }

  for (const doorId of ['door_1', 'door_2'] as const) {
    if (castle.doors.filter((door) => door.doorId === doorId).length !== 1) {
      issues.push(`door_faucet_${doorId.slice(-1)}: exactly one is required`);
    }
  }
  if (castle.cells.length === 0) issues.push('cell_<id>: at least one is required');
  for (const cell of castle.cells) {
    if (!roomIds.has(cell.roomId)) issues.push(`${cell.id}: is not inside a room`);
  }

  for (const [kind, spawns] of Object.entries(castle.spawns) as Array<[string, CastleData['spawns']['players']]>) {
    if (spawns.length === 0) issues.push(`spawns.${kind}: is empty`);
    for (const spawn of spawns) {
      const room = castle.rooms.find(({ id }) => id === spawn.roomId);
      if (!room || !aabbContains(room.aabb, spawn.position, 0.01)) {
        issues.push(`spawns.${kind}: [${spawn.position.join(', ')}] is not inside ${spawn.roomId}`);
      }
    }
  }
  return issues;
}
