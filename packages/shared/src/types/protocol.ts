import type { PuzzlePromptData, PuzzleType } from '../puzzles/schemas.js';
import type {
  DadaMistriState, NoiseEvent, PlayerState, PropState, StairShaftState, Storey, WorldItemState,
} from './entities.js';
import type { DoorId, FilteredModeState, KeyId } from './modes.js';
import type { CatchRule, LobbySeat, RoomConfig, RoomPhase, SeatRole } from './room.js';

/** Bump on any incompatible message change. Sent by clients when creating or joining a room. */
export const PROTOCOL_VERSION = 1;

/** Castle state as one particular viewer is allowed to see it (INV-08). */
export interface FilteredRoomState {
  roomCode: string;
  phase: RoomPhase;
  config: RoomConfig;
  viewerId: string;
  viewerRole: SeatRole;
  players: PlayerState[];
  /** Null outside a match. */
  dada: DadaMistriState | null;
  props: PropState[];
  stairs: StairShaftState[];
  /** Visible loose items. Hidden keys must not appear here for active players. */
  items: WorldItemState[];
  /** Null outside a match. */
  mode: FilteredModeState | null;
}

/** First message on a new socket: exactly one of create or join. */
export type ClientHandshakeMessage =
  | { type: 'create_room'; protocolVersion: number; name: string; config?: Partial<RoomConfig> }
  | { type: 'join_room'; protocolVersion: number; roomCode: string; name: string;
      role: Exclude<SeatRole, 'eliminated_spectator'> };

export type ClientToServerMessage =
  | ClientHandshakeMessage
  | { type: 'leave_room' }
  | { type: 'ping'; clientTimeMs: number }
  | { type: 'admin_update_config'; config: Partial<RoomConfig> }
  | { type: 'admin_start_match' }
  | { type: 'player_input'; seq: number; dtMs: number; moveX: number; moveZ: number;
      yaw: number; pitch: number; sprint: boolean; crouch: boolean; flashlight: boolean }
  | { type: 'interact_world'; targetId: string; action: 'pickup' | 'drop' | 'use' | 'kick' | 'slam' }
  | { type: 'throw_held_item'; dirX: number; dirY: number; dirZ: number; power: number }
  /** `payload` is untrusted: check it with `isPuzzleAttempt`. */
  | { type: 'puzzle_submit'; doorId: DoorId; payload: unknown }
  /** Noisy lock-break input while sealed in a Survival capture cell. */
  | { type: 'capture_struggle_tick' }
  | { type: 'voice_level'; rms: number }
  | { type: 'quick_ping'; kind: 'danger' | 'dada_here' | 'need_help' | 'found_item';
      x: number; y: number; z: number; storey: Storey }
  | { type: 'rtc_signal'; targetPeerId: string; signal: unknown };

export type JoinRejectReason =
  | 'room_not_found'
  | 'players_full'
  | 'spectators_full'
  | 'match_in_progress'
  | 'invalid_name'
  | 'protocol_mismatch';

export type ServerErrorCode =
  | 'bad_message'
  | 'not_in_room'
  | 'not_admin'
  | 'wrong_phase'
  | 'rate_limited'
  | 'internal';

export type ServerToClientEvent =
  | { type: 'room_joined'; protocolVersion: number; roomCode: string; selfId: string;
      role: SeatRole; isAdmin: boolean; serverTimeMs: number }
  | { type: 'join_rejected'; reason: JoinRejectReason; message: string }
  /** Sent to the whole room whenever a seat, the config or the phase changes. */
  | { type: 'lobby_update'; phase: RoomPhase; config: RoomConfig; seats: LobbySeat[] }
  | { type: 'error'; code: ServerErrorCode; message: string }
  | { type: 'pong'; clientTimeMs: number; serverTimeMs: number }
  | { type: 'room_snapshot'; tick: number; serverTimeMs: number; state: FilteredRoomState }
  | { type: 'noise_impulse'; event: NoiseEvent }
  | { type: 'key_glimpse'; keyId: KeyId; splinePoints: Array<[number, number, number]>; durationMs: number }
  | { type: 'puzzle_prompt'; doorId: DoorId; version: number; puzzleType: PuzzleType; promptData: PuzzlePromptData }
  | { type: 'puzzle_result'; doorId: DoorId; accepted: boolean; mutated: boolean }
  | { type: 'stair_warning'; shaftIds: string[]; countdownMs: number }
  | { type: 'player_caught'; playerId: string; mode: CatchRule; cellId: string | null; eliminated: boolean }
  | { type: 'player_pinged'; playerId: string; kind: 'danger' | 'dada_here' | 'need_help' | 'found_item';
      x: number; y: number; z: number; storey: Storey }
  | { type: 'match_ended'; winnerIds: string[]; reason: string }
  | { type: 'rtc_signal'; fromPeerId: string; signal: unknown };
