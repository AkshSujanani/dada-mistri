import {
  CASTLE_DATA, defaultStairConnections,
  type DoorState, type FilteredEscapeModeState, type FilteredRoomState, type PlayerState, type StairShaftState,
} from '@dada-mistri/shared';

export const SELF = 'me';

export const player = (extra: Partial<PlayerState> = {}): PlayerState => ({
  id: SELF, name: 'Asha', role: 'player', isAdmin: true, storey: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, posture: 'stand',
  livesRemaining: 2, capturedCellId: null, heldItem: null, dustBlindUntilMs: 0, lastAckInputSeq: 0, ...extra,
});

const door = (id: 'door_1' | 'door_2'): DoorState =>
  ({ id, keyInserted: false, puzzleSolved: false, unlocked: false, puzzleType: 'gear_tumbler', puzzleVersion: 1 });

export const escapeMode = (extra: Partial<FilteredEscapeModeState> = {}): FilteredEscapeModeState => ({
  mode: 'escape',
  keys: {
    key_1: { id: 'key_1', status: 'hidden', holderId: null, position: null },
    key_2: { id: 'key_2', status: 'hidden', holderId: null, position: null },
  },
  doors: { door_1: door('door_1'), door_2: door('door_2') },
  hoseState: 'unattached', faucetValveOpen: false,
  suppliesDelivered: { bricks: false, cement: false, mason_tools: false }, bridgeProgress: 0, ...extra,
});

export const survivalMode = { mode: 'survival', matchEndsAtMs: 0, lockedStoreys: [], warningStorey: null, warningEndsAtMs: null, nextLockdownAtMs: null, suddenDeath: false, alivePlayerCount: 2 } as const;

const flights = defaultStairConnections(CASTLE_DATA.stairShafts);
export const stairs = (): StairShaftState[] => CASTLE_DATA.stairShafts.map(({ id }) =>
  ({ id, phase: 'idle', connection: flights.get(id) ?? null, nextConnection: null, progress: 0 }));

export const roomState = (extra: Partial<FilteredRoomState> = {}): FilteredRoomState => ({
  roomCode: 'ABCDEF', phase: 'in_match', viewerId: SELF, viewerRole: 'player',
  config: { mode: 'escape', catchRule: 'two_strikes', proximityVoiceEnabled: false, stairShiftPace: 'normal', survivalFogSpeed: 'normal' },
  players: [player()], dada: null, props: [], stairs: stairs(), items: [], mode: escapeMode(), ...extra,
});
