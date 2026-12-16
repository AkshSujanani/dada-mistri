export type GameMode = 'survival' | 'escape';
export type CatchRule = 'capture_cell' | 'two_strikes';
export type SeatRole = 'player' | 'spectator_lobby' | 'eliminated_spectator';
export type RoomPhase = 'lobby' | 'in_match' | 'ended';

export interface RoomConfig {
  mode: GameMode;
  catchRule: CatchRule;
  proximityVoiceEnabled: boolean;
  stairShiftPace: 'normal' | 'fast';
  survivalFogSpeed: 'normal' | 'turbo';
}

/** One occupied seat as shown in the lobby. */
export interface LobbySeat {
  id: string;
  name: string;
  role: SeatRole;
  isAdmin: boolean;
  connected: boolean;
}
