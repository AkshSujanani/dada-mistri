import type {
  FilteredKeyState, FilteredModeState, FilteredRoomState, KeyState, RoomPhase, SeatRole,
} from '@dada-mistri/shared';
import type { SimulationLoop } from '../engine/SimulationLoop.js';
import { round3 } from '../util/geometry.js';

export interface Viewer {
  id: string;
  role: SeatRole;
}

function rounded<T extends { x: number; y: number; z: number }>(value: T): T {
  return { ...value, x: round3(value.x), y: round3(value.y), z: round3(value.z) };
}

/** INV-08: survivors see a hidden key only from inside its room, and never see where a flying one is. */
function filterKey(key: KeyState, isSpectator: boolean, viewerRoomId: string | null): FilteredKeyState {
  const isVisible = isSpectator || key.status === 'dropped' || key.status === 'held'
    || (key.status === 'hidden' && key.roomId !== null && key.roomId === viewerRoomId);
  const { storey, x, y, z } = rounded(key);
  return { id: key.id, status: key.status, holderId: key.holderId, position: isVisible ? { storey, x, y, z } : null };
}

function filterMode(loop: SimulationLoop, viewer: Viewer): FilteredModeState {
  const state = loop.mode.getState();
  if (state.mode === 'survival') return state;
  const isSpectator = viewer.role !== 'player';
  const roomId = loop.match.players.get(viewer.id)?.roomId ?? null;
  const { key_1, key_2 } = state.keys;
  return { ...state, keys: { key_1: filterKey(key_1, isSpectator, roomId), key_2: filterKey(key_2, isSpectator, roomId) } };
}

/** The match as one viewer may see it. Built from a whitelist, so new server state stays private. */
export function buildRoomState(loop: SimulationLoop, roomCode: string, phase: RoomPhase, viewer: Viewer): FilteredRoomState {
  const { match } = loop;
  return {
    roomCode,
    phase,
    config: { ...match.config },
    viewerId: viewer.id,
    viewerRole: viewer.role,
    players: [...match.players.values()].filter(({ connected }) => connected).map(({ state }) => rounded(state)),
    dada: rounded(loop.dada.state),
    props: loop.furniture.props.map(rounded),
    stairs: loop.stairs.getStates(),
    items: [...match.items.values()].map(rounded),
    mode: filterMode(loop, viewer),
  };
}
