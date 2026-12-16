import type { PuzzleType } from '../puzzles/schemas.js';
import type { Storey } from './entities.js';

export type KeyId = 'key_1' | 'key_2';
export type DoorId = 'door_1' | 'door_2';

export interface SurvivalModeState {
  mode: 'survival';
  matchEndsAtMs: number;
  /** In the order they were locked. */
  lockedStoreys: Storey[];
  warningStorey: Storey | null;
  warningEndsAtMs: number | null;
  nextLockdownAtMs: number | null;
  suddenDeath: boolean;
  alivePlayerCount: number;
}

/**
 * Server-side key truth. While `flying`, `canPickup` must be false (INV-07).
 * Send clients a `FilteredKeyState` instead (INV-08).
 */
export interface KeyState {
  id: KeyId;
  status: 'hidden' | 'flying' | 'held' | 'dropped' | 'used';
  canPickup: boolean;
  roomId: string | null;
  storey: Storey;
  x: number; y: number; z: number;
  holderId: string | null;
  nextFlightAtMs: number | null;
}

export interface FilteredKeyState {
  id: KeyId;
  status: KeyState['status'];
  holderId: string | null;
  /** Null for active players while the key is hidden or flying (INV-08). */
  position: { storey: Storey; x: number; y: number; z: number } | null;
}

export interface DoorState {
  id: DoorId;
  keyInserted: boolean;
  puzzleSolved: boolean;
  /** True once both the key and the puzzle are done. */
  unlocked: boolean;
  puzzleType: PuzzleType;
  puzzleVersion: number;
}

export type HoseState = 'unattached' | 'attached_to_faucet' | 'connected_to_bridge';

export interface BridgeSupplies {
  bricks: boolean;
  cement: boolean;
  mason_tools: boolean;
}

export interface EscapeModeState {
  mode: 'escape';
  keys: Record<KeyId, KeyState>;
  doors: Record<DoorId, DoorState>;
  hoseState: HoseState;
  faucetValveOpen: boolean;
  suppliesDelivered: BridgeSupplies;
  /** 0 to 100. The exit is open at 100. */
  bridgeProgress: number;
}

export type FilteredEscapeModeState = Omit<EscapeModeState, 'keys'> & {
  keys: Record<KeyId, FilteredKeyState>;
};

export type ModeState = SurvivalModeState | EscapeModeState;
export type FilteredModeState = SurvivalModeState | FilteredEscapeModeState;
