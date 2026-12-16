import type { NoiseKind } from '../constants/noise.js';
import type { SeatRole } from './room.js';

export type Posture = 'stand' | 'crouch' | 'crawl';
export type Storey = 1 | 2 | 3 | 4 | 5;

export type ItemKind =
  // Escape supplies
  | 'key_1' | 'key_2' | 'bricks' | 'cement' | 'mason_tools' | 'hose'
  // Survival and decoy sabotage items
  | 'throw_brick' | 'throw_bucket' | 'throw_bottle' | 'dust_pouch' | 'sound_bait';

export interface ItemRef {
  entityId: string;
  kind: ItemKind;
  /** True for bricks, cement and hose, which are blocked from crawl tunnels (INV-06). */
  isHeavyCargo: boolean;
}

/** An item lying in the world. Never use this for hidden keys (INV-08). */
export interface WorldItemState extends ItemRef {
  storey: Storey;
  x: number; y: number; z: number;
}

export interface PlayerState {
  id: string;
  name: string;
  role: SeatRole;
  isAdmin: boolean;
  storey: Storey;
  /** Feet position. */
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  posture: Posture;
  livesRemaining: number;
  capturedCellId: string | null;
  heldItem: ItemRef | null;
  dustBlindUntilMs: number;
  lastAckInputSeq: number;
}

export interface DadaMistriState {
  x: number; y: number; z: number;
  yaw: number;
  storey: Storey;
  aiState: 'patrol' | 'investigate' | 'wall_telegraph' | 'wall_phase' | 'chase';
  phaseTelegraph: { wallId: string; exitRoomId: string; progress: number } | null;
}

export type PropSize = 'small' | 'heavy';

export interface PropState {
  /** Matches a `CastleProp.id`. */
  id: string;
  size: PropSize;
  storey: Storey;
  x: number; y: number; z: number;
  yaw: number;
  toppled: boolean;
}

/** Two storeys joined by a stair flight, lower storey first. */
export type StoreyPair = readonly [lower: Storey, upper: Storey];

export interface StairShaftState {
  /** Matches a `CastleStairShaft.id`. */
  id: string;
  phase: 'idle' | 'warning' | 'shifting';
  /** The walkable flight. Null while shifting. */
  connection: StoreyPair | null;
  /** The flight being moved to during `warning` and `shifting`, otherwise null. */
  nextConnection: StoreyPair | null;
  /** 0 to 1 through the current phase; 0 when idle. */
  progress: number;
}

export interface NoiseEvent {
  kind: NoiseKind;
  storey: Storey;
  x: number; y: number; z: number;
  /** 0-100 at the source. */
  loudness: number;
  /** Breaks ties between equally loud events; higher wins. */
  priority: number;
  timestampMs: number;
  /** Player or prop that caused it, or null when that is unknown or must stay private. */
  sourceId: string | null;
}
