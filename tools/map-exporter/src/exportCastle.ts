import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PROP_BUMP_LOUDNESS, STOREYS, aabbCenter, aabbContains, distanceToAabb, findRoomAt, findTunnelConnections,
  storeyFloorY, storeyFromY, validateCastle,
  type Aabb, type CastleData, type CastleRoom, type CastleStairShaft, type CastleWall, type CastleWallPhaseLink,
  type DoorId, type PropSize, type Storey, type StoreyPair, type Vec3,
} from '@dada-mistri/shared';
import { mergeBoxes, readGlbNodes, type Box, type GlbNode } from './glb.js';
import { generateSpawns } from './spawns.js';

export const CASTLE_DATA_PATH = fileURLToPath(
  new URL('../../../packages/shared/src/castle/castle-data.json', import.meta.url),
);

/** Thrown when a .glb breaks the authoring contract. Lists every problem, not only the first. */
export class CastleExportError extends Error {
  override readonly name = 'CastleExportError';

  constructor(readonly issues: readonly string[]) {
    super(`castle .glb is invalid:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
  }
}

// ARCHITECTURE.md section 7. Order does not matter: no prefix is the start of another.
const NAME_PATTERNS = {
  wall: /^col_wall_([1-5])_.+$/,
  room: /^room_([1-5])_.+$/,
  tunnel: /^tunnel_([1-5])_.+$/,
  stairShaft: /^stair_shaft_.+$/,
  wallPhase: /^wall_phase_.+_.+$/,
  prop: /^prop_(small|heavy)_.+$/,
  door: /^door_faucet_([12])$/,
  faucetSocket: /^faucet_socket$/,
  bridgeSite: /^bridge_site$/,
  cell: /^cell_.+$/,
} as const;
type NodeKind = keyof typeof NAME_PATTERNS;

/** Names that look like contract nodes. One of these that matches no pattern is a typo. */
const RESERVED_PREFIX = /^(col_wall|room|tunnel|stair_shaft|wall_phase|prop_small|prop_heavy|door_faucet|faucet_socket|bridge_site|cell)(_|\.|$)/;

interface TaggedNode {
  name: string;
  /** The first capture group of the name pattern, e.g. the storey. */
  tag: string;
  aabb: Aabb;
  origin: Vec3;
  extras: Record<string, unknown>;
}

/** Rounds to 0.1 mm, which hides float32 noise and keeps the JSON small. */
function round(value: number): number {
  return Math.round(value * 1e4) / 1e4 + 0;
}

function roundPoint([x, y, z]: Vec3): Vec3 {
  return [round(x), round(y), round(z)];
}

function classify(name: string): { kind: NodeKind; tag: string } | null {
  for (const kind of Object.keys(NAME_PATTERNS) as NodeKind[]) {
    const match = NAME_PATTERNS[kind].exec(name);
    if (match) return { kind, tag: match[1] ?? '' };
  }
  return null;
}

/** Bounds of a node and its purely visual descendants. Nested contract nodes keep their own bounds. */
function subtreeBounds(node: GlbNode): Box | null {
  const boxes = node.children.filter((child) => !RESERVED_PREFIX.test(child.name)).map(subtreeBounds);
  return mergeBoxes([node.meshBounds, ...boxes].filter((box): box is Box => box !== null));
}

function isNumberList(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

/** Half the width and depth, and the height, of the zone around a bridge marker without a mesh. */
const BRIDGE_MARKER_REACH = 1;
const BRIDGE_MARKER_HEIGHT = 2;

/**
 * Bounds for a node without a mesh, or null if that kind of node needs one. A bridge marker may set
 * `extras.gapZ` to the world-space [from, to] Z range of the chasm.
 */
function markerBounds(kind: NodeKind, { name, origin, extras }: GlbNode, issues: string[]): Box | null {
  if (kind === 'wallPhase' || kind === 'faucetSocket') return { min: origin, max: origin };
  if (kind !== 'bridgeSite') return null;
  const [x, y, z] = origin;
  const gapZ = extras?.gapZ ?? [z - BRIDGE_MARKER_REACH, z + BRIDGE_MARKER_REACH];
  if (!isNumberList(gapZ, 2) || gapZ[0] === gapZ[1]) {
    issues.push(`${name}: extras.gapZ must be two different numbers, [from, to]`);
    return { min: origin, max: origin };
  }
  return {
    min: [x - BRIDGE_MARKER_REACH, y, Math.min(...gapZ)],
    max: [x + BRIDGE_MARKER_REACH, y + BRIDGE_MARKER_HEIGHT, Math.max(...gapZ)],
  };
}

function collectNodes(roots: readonly GlbNode[], issues: string[]): Record<NodeKind, TaggedNode[]> {
  const found = Object.fromEntries(
    Object.keys(NAME_PATTERNS).map((kind) => [kind, [] as TaggedNode[]]),
  ) as Record<NodeKind, TaggedNode[]>;

  const visit = (node: GlbNode): void => {
    const match = classify(node.name);
    if (match) {
      const box = subtreeBounds(node) ?? markerBounds(match.kind, node, issues);
      if (box === null) {
        issues.push(`${node.name}: has no mesh, so its size is unknown`);
      } else {
        found[match.kind].push({
          name: node.name,
          tag: match.tag,
          aabb: { min: roundPoint(box.min), max: roundPoint(box.max) },
          origin: roundPoint(node.origin),
          extras: node.extras ?? {},
        });
      }
    } else if (RESERVED_PREFIX.test(node.name)) {
      issues.push(`${node.name}: uses a reserved prefix but does not match the naming contract`);
    }
    node.children.forEach(visit);
  };
  roots.forEach(visit);
  return found;
}

const centerStorey = (node: TaggedNode): Storey => storeyFromY(aabbCenter(node.aabb)[1]);

/** Full id for a wall-phase endpoint written as `room_1_hall`, `1_hall`, or `hall` if unambiguous. */
function matchEndpoint(text: string, ids: readonly string[]): string[] {
  return ids.filter((id) => {
    const withoutKind = id.slice(id.indexOf('_') + 1);
    const withoutStorey = withoutKind.slice(withoutKind.indexOf('_') + 1);
    return text === id || text === withoutKind || text === withoutStorey;
  });
}

/**
 * Splits `wall_phase_<from>__<to>` or `wall_phase_<from>_<to>` into two zone ids. An explicit `__`
 * wins. Otherwise, since ids may contain underscores, every `_` is tried against the zones that
 * exist. Tunnels take part so they can be rejected by name.
 */
function parseWallPhaseEndpoints(name: string, zoneIds: readonly string[], issues: string[]): [string, string] | null {
  // Blender appends .001 and so on to duplicate names.
  const body = name.slice('wall_phase_'.length).replace(/\.\d{3}$/, '');
  const splitAt = (separator: string): Array<[string, string]> => {
    const matches: Array<[string, string]> = [];
    for (let split = body.indexOf(separator); split !== -1; split = body.indexOf(separator, split + 1)) {
      for (const from of matchEndpoint(body.slice(0, split), zoneIds)) {
        for (const to of matchEndpoint(body.slice(split + separator.length), zoneIds)) matches.push([from, to]);
      }
    }
    return matches;
  };
  const explicit = splitAt('__');
  const pairs = explicit.length > 0 ? explicit : splitAt('_');
  if (pairs.length === 1) return pairs[0]!;
  if (pairs.length > 1) {
    issues.push(`${name}: endpoints are ambiguous (${pairs.map((pair) => pair.join(' -> ')).join('; ')}); use full room names`);
  } else if (/(^|_)tunnel_/.test(body)) {
    issues.push(`${name}: wall-phase endpoints must be rooms, never tunnels (INV-05)`);
  } else {
    issues.push(`${name}: endpoints do not match two existing rooms`);
  }
  return null;
}

/** Rooms are authored by hand, so a landing this close to a room edge still belongs to it. */
const LANDING_REACH = 1.5;

function nearestRoomId(rooms: readonly CastleRoom[], point: Vec3): string {
  const inside = findRoomAt({ rooms: [...rooms] }, point);
  if (inside) return inside.id;
  const nearest = rooms
    .map(({ id, aabb }) => ({ id, distance: distanceToAabb(aabb, point) }))
    .sort((a, b) => a.distance - b.distance)[0];
  return nearest && nearest.distance <= LANDING_REACH ? nearest.id : '';
}

/**
 * Storey pairs from `extras.flights`, a list of `{ start, end }` world-space points (Y up), or null
 * if the node has no such list. Flights may be written in either direction.
 */
function readFlights({ name, extras }: TaggedNode, issues: string[]): StoreyPair[] | null {
  if (extras.flights === undefined) return null;
  const flights: unknown[] = Array.isArray(extras.flights) ? extras.flights : [extras.flights];
  const pairs = new Map<string, StoreyPair>();
  flights.forEach((flight, index) => {
    const { start, end } = (flight ?? {}) as { start?: unknown; end?: unknown };
    if (!isNumberList(start, 3) || !isNumberList(end, 3)) {
      issues.push(`${name}: extras.flights[${index}] needs start and end points of three numbers`);
      return;
    }
    const a = storeyFromY(start[1]! + 0.05);
    const b = storeyFromY(end[1]! + 0.05);
    if (a === b) {
      issues.push(`${name}: extras.flights[${index}] starts and ends on storey ${a}`);
      return;
    }
    const pair: StoreyPair = a < b ? [a, b] : [b, a];
    pairs.set(pair.join('-'), pair);
  });
  return [...pairs.values()];
}

function toStairShaft(node: TaggedNode, rooms: readonly CastleRoom[], issues: string[]): CastleStairShaft {
  const { min, max } = node.aabb;
  const [x, , z] = aabbCenter(node.aabb);
  const tolerance = 0.1;
  const flights = readFlights(node, issues);
  const served = STOREYS.filter((storey) => {
    if (flights) return flights.some((pair) => pair.includes(storey));
    // Without authored flights, there is a landing on every storey floor the shaft reaches.
    const floorY = storeyFloorY(storey);
    return floorY >= min[1] - tolerance && floorY <= max[1] + tolerance;
  });
  return {
    id: node.name,
    aabb: node.aabb,
    pivot: node.origin,
    axis: max[0] - min[0] >= max[2] - min[2] ? 'x' : 'z',
    landings: served.map((storey) => ({
      storey,
      roomId: nearestRoomId(rooms.filter((room) => room.storey === storey), [x, storeyFloorY(storey) + 0.5, z]),
    })),
    connections: flights ?? served.slice(1).map((upper, index): StoreyPair => [served[index]!, upper]),
  };
}

function toWallPhaseLink(
  node: TaggedNode, zoneIds: readonly string[], walls: readonly CastleWall[], issues: string[],
): CastleWallPhaseLink | null {
  const endpoints = parseWallPhaseEndpoints(node.name, zoneIds, issues);
  if (!endpoints) return null;
  const position = roundPoint(aabbCenter(node.aabb));
  const nearest = walls
    .map(({ id, aabb }) => ({ id, distance: distanceToAabb(aabb, position) }))
    .sort((a, b) => a.distance - b.distance)[0];
  if (!nearest || nearest.distance > 1) {
    issues.push(`${node.name}: is not placed on a wall`);
    return null;
  }
  return { id: node.name, fromRoomId: endpoints[0], toRoomId: endpoints[1], wallId: nearest.id, position };
}

/**
 * Converts an authored castle into collision and navigation data. Coordinates are kept exactly as
 * in the .glb (right-handed, Y up, metres). Throws `CastleExportError` if the castle is invalid.
 */
export function exportCastleFromGlb(glbBuffer: Uint8Array): CastleData {
  const issues: string[] = [];
  const nodes = collectNodes(readGlbNodes(glbBuffer), issues);

  const named = ({ name, tag, aabb }: TaggedNode) => ({ id: name, storey: Number(tag) as Storey, aabb });
  const placed = (node: TaggedNode) => ({ id: node.name, storey: centerStorey(node), aabb: node.aabb });

  const only = (kind: 'faucetSocket' | 'bridgeSite', name: string) => {
    if (nodes[kind].length !== 1) issues.push(`${name}: expected exactly one node, found ${nodes[kind].length}`);
    return nodes[kind][0] ? placed(nodes[kind][0]) : null;
  };
  const faucetSocket = only('faucetSocket', 'faucet_socket');
  const bridgeSite = only('bridgeSite', 'bridge_site');

  const walls = nodes.wall.map(named);
  const rooms = nodes.room.map(named);
  const tunnels = nodes.tunnel.map(named);
  const zoneIds = [...rooms, ...tunnels].map(({ id }) => id);

  const geometry = {
    version: 1 as const,
    walls,
    rooms,
    tunnels: tunnels.map((tunnel) => ({ ...tunnel, connects: findTunnelConnections(tunnel, rooms, tunnels) })),
    stairShafts: nodes.stairShaft.map((node) => toStairShaft(node, rooms, issues)),
    wallPhaseLinks: nodes.wallPhase
      .map((node) => toWallPhaseLink(node, zoneIds, walls, issues))
      .filter((link) => link !== null),
    props: nodes.prop.map((node) => {
      const { min, max } = node.aabb;
      const [x, , z] = aabbCenter(node.aabb);
      const size = node.tag as PropSize;
      return {
        ...placed(node),
        size,
        position: roundPoint([x, min[1], z]),
        radius: round(Math.max(max[0] - min[0], max[2] - min[2]) / 2),
        bumpLoudness: PROP_BUMP_LOUDNESS[size],
      };
    }),
    doors: nodes.door.map((node) => ({ ...placed(node), doorId: `door_${node.tag}` as DoorId })),
    cells: nodes.cell.map((node) => ({
      ...placed(node),
      roomId: rooms.find((room) => aabbContains(room.aabb, aabbCenter(node.aabb)))?.id ?? '',
    })),
  };

  if (!faucetSocket || !bridgeSite) throw new CastleExportError(issues);
  const withoutSpawns = { ...geometry, faucetSocket, bridgeSite };
  const castle: CastleData = { ...withoutSpawns, spawns: generateSpawns(withoutSpawns) };
  issues.push(...validateCastle(castle));
  if (issues.length > 0) throw new CastleExportError(issues);
  return castle;
}

/** One array entry per line: readable diffs without one line per number. */
export function serializeCastle(castle: CastleData): string {
  const format = (value: unknown, indent: string): string => {
    if (Array.isArray(value)) {
      if (value.length === 0) return '[]';
      return `[\n${value.map((entry) => `${indent}  ${JSON.stringify(entry)}`).join(',\n')}\n${indent}]`;
    }
    return JSON.stringify(value);
  };
  const object = (value: object, indent: string): string => `{\n${Object.entries(value)
    .map(([key, entry]) => `${indent}  ${JSON.stringify(key)}: ${
      key === 'spawns' ? object(entry as object, `${indent}  `) : format(entry, `${indent}  `)}`)
    .join(',\n')}\n${indent}}`;
  return `${object(castle, '')}\n`;
}

export async function writeCastleData(castle: CastleData, path = CASTLE_DATA_PATH): Promise<void> {
  await writeFile(path, serializeCastle(castle));
  console.log(
    `Wrote ${path}: ${castle.rooms.length} rooms, ${castle.walls.length} walls, `
    + `${castle.tunnels.length} tunnels, ${castle.stairShafts.length} stair shafts, `
    + `${castle.wallPhaseLinks.length} wall-phase links.`,
  );
}

async function main(): Promise<void> {
  const glbPath = process.argv[2];
  if (!glbPath) {
    console.error('Usage: npm run export-castle -- <path-to-glb>');
    process.exitCode = 1;
    return;
  }
  try {
    // npm runs scripts from the workspace root; INIT_CWD is where the user typed the command.
    const glb = await readFile(resolve(process.env.INIT_CWD ?? process.cwd(), glbPath));
    await writeCastleData(exportCastleFromGlb(glb));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
