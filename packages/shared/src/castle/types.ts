import type { PropSize, Storey, StoreyPair } from '../types/entities.js';
import type { DoorId } from '../types/modes.js';

/**
 * Castle geometry contract (INV-10). 1 unit = 1 m, Y up, and the axes are exactly those of the
 * source glTF file: RIGHT-HANDED. Babylon.js is left-handed by default and would mirror the .glb
 * along X relative to this data, so the client must set `scene.useRightHandedSystem = true`.
 */
export const STOREY_COUNT = 5;
export const STOREY_HEIGHT = 4;
export const STOREYS: readonly Storey[] = [1, 2, 3, 4, 5];

export type Vec3 = readonly [x: number, y: number, z: number];

export interface Aabb {
  min: Vec3;
  max: Vec3;
}

/** The playable footprint. Players are always kept inside it. */
export const CASTLE_BOUNDS: Aabb = {
  min: [-18, 0, -14],
  max: [18, STOREY_COUNT * STOREY_HEIGHT, 14],
};

interface CastleVolume {
  /** The source node name, unique across the castle. */
  id: string;
  storey: Storey;
  aabb: Aabb;
}

/** Solid, static, axis-aligned. A wall with an opening must be exported as several boxes. */
export type CastleWall = CastleVolume;

/** A named zone, e.g. `room_1_courtyard`. Doorways between rooms are derived from wall gaps. */
export type CastleRoom = CastleVolume;

/** A crawl-only volume (INV-05, INV-06). */
export interface CastleTunnel extends CastleVolume {
  /** Rooms and tunnels that open onto either end of this one. */
  connects: string[];
}

export interface CastleStairLanding {
  storey: Storey;
  roomId: string;
}

/**
 * A vertical shaft holding one movable flight. The flight climbs along `axis`, from the min side
 * of the shaft at the lower storey to the max side at the upper storey.
 */
export interface CastleStairShaft {
  id: string;
  aabb: Aabb;
  pivot: Vec3;
  axis: 'x' | 'z';
  landings: CastleStairLanding[];
  /** Every flight this shaft can shift to. It holds one at a time. */
  connections: StoreyPair[];
}

/** Dada Mistri may walk through `wallId` from one room into the other, in this direction only. */
export interface CastleWallPhaseLink {
  id: string;
  fromRoomId: string;
  toRoomId: string;
  /** The wall closest to the link marker. */
  wallId: string;
  position: Vec3;
}

export interface CastleProp extends CastleVolume {
  size: PropSize;
  /** Feet position. */
  position: Vec3;
  radius: number;
  bumpLoudness: number;
}

/** Solid until unlocked. Not included in `walls`. */
export interface CastleDoor extends CastleVolume {
  doorId: DoorId;
}

export interface CastleCell extends CastleVolume {
  roomId: string;
}

export interface SpawnPoint {
  storey: Storey;
  roomId: string;
  /** Feet position. */
  position: Vec3;
}

export interface ItemSpawnPoint extends SpawnPoint {
  /** False when the only way out is a crawl tunnel, so heavy cargo would be stuck here (INV-06). */
  allowsHeavyCargo: boolean;
}

/** All points are clear floor, outside rooms sealed by the faucet doors. */
export interface CastleSpawns {
  /** At least `MAX_PLAYERS` points on every storey. */
  players: SpawnPoint[];
  dada: SpawnPoint[];
  /** At most one per room. */
  keys: SpawnPoint[];
  items: ItemSpawnPoint[];
}

export interface CastleData {
  version: 1;
  walls: CastleWall[];
  rooms: CastleRoom[];
  tunnels: CastleTunnel[];
  stairShafts: CastleStairShaft[];
  wallPhaseLinks: CastleWallPhaseLink[];
  props: CastleProp[];
  doors: CastleDoor[];
  faucetSocket: CastleVolume;
  bridgeSite: CastleVolume;
  cells: CastleCell[];
  spawns: CastleSpawns;
}
