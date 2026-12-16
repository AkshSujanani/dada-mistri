import {
  CASTLE_DATA, EYE_HEIGHT_CRAWL, EYE_HEIGHT_CROUCH, EYE_HEIGHT_STAND, MAX_MOVE_DT_MS, MAX_STEP_HEIGHT,
  createCollisionWorld, findRoomAt, stepCharacter, storeyFloorY, storeyFromY,
  type CastleData, type CastleStairShaft, type CharacterBody, type ClientToServerMessage, type CollisionWorld,
  type DoorId, type FilteredRoomState, type ItemRef, type PlayerState, type Posture, type StairShaftState,
  type Storey, type StoreyPair, type Vec3,
} from '@dada-mistri/shared';
import { clamp, damp, distance3, lerp, type Point3 } from '../util/math.js';

export type PlayerInputMessage = Extract<ClientToServerMessage, { type: 'player_input' }>;

/** What the player wants to do this frame. */
export interface MoveIntent {
  moveX: number;
  moveZ: number;
  sprint: boolean;
  crouch: boolean;
  flashlight: boolean;
}

export const IDLE_INTENT: MoveIntent = { moveX: 0, moveZ: 0, sprint: false, crouch: false, flashlight: false };
export const RECONCILE_DISTANCE = 0.15;
export const EYE_HEIGHT: Readonly<Record<Posture, number>> = {
  stand: EYE_HEIGHT_STAND, crouch: EYE_HEIGHT_CROUCH, crawl: EYE_HEIGHT_CRAWL,
};

/** Shorter frames are added up, so that a 240 Hz screen does not flood the server. */
const MIN_INPUT_MS = 12;
/** Without an answer for this many inputs (about two seconds) the oldest are given up. */
const MAX_PENDING = 160;
const MAX_PITCH = 1.5;
/** Corrections larger than this are respawns and the like, which must not be smoothed. */
const SNAP_DISTANCE = 2;
const CORRECTION_RATE = 12;
const EYE_RATE = 10;
/** As long as the server takes to move a flight of stairs. */
const STAIR_SHIFT_MS = 4000;

// --- The world the prediction runs in --------------------------------------------------------------

/** Same test as the server: while the bridge is unfinished, the chasm on storey 1 is solid. */
export const isChasmOpen = ({ mode }: Pick<FilteredRoomState, 'mode'>): boolean =>
  mode?.mode === 'escape' && mode.bridgeProgress < 100;

/** Survival never unlocks the faucet doors. */
export const closedDoorsOf = ({ mode }: Pick<FilteredRoomState, 'mode'>): DoorId[] =>
  (['door_1', 'door_2'] as const).filter((id) => mode?.mode !== 'escape' || !mode.doors[id].unlocked);

/** The collision world of `Match.ts`, plus the sealed-cell rule of `MovementSystem.ts`. */
export function buildPredictionWorld(
  castle: CastleData, state: Pick<FilteredRoomState, 'mode' | 'stairs'>, capturedCellId: string | null,
): CollisionWorld {
  const world = createCollisionWorld(castle, {
    stairConnections: new Map(state.stairs.map(({ id, connection }) => [id, connection])),
    closedDoors: closedDoorsOf(state),
  });
  const open = isChasmOpen(state) ? { ...world, solids: [...world.solids, castle.bridgeSite.aabb] } : world;
  const cell = castle.cells.find(({ id }) => id === capturedCellId);
  return cell ? { ...open, tunnels: [], ramps: [], bounds: cell.aabb } : open;
}

/** Changes exactly when `buildPredictionWorld` would return something else. */
function worldKey(state: FilteredRoomState, capturedCellId: string | null): string {
  const stairs = state.stairs.map(({ connection }) => connection?.join('-') ?? 'x').join();
  return `${stairs}|${closedDoorsOf(state).join()}|${isChasmOpen(state)}|${capturedCellId}`;
}

/** True once the player has crossed the finished bridge. The server ignores their input from then on. */
export function hasCrossedBridge(castle: CastleData, { mode }: Pick<FilteredRoomState, 'mode'>, feet: Point3): boolean {
  if (mode?.mode !== 'escape' || mode.bridgeProgress < 100) return false;
  const { min, max } = castle.bridgeSite.aabb;
  return storeyFromY(feet.y) === 1 && feet.x >= min[0] && feet.x <= max[0] && feet.z >= max[2];
}

/** Height of a flight above a floor-plan point, or null outside the shaft. */
function flightHeight({ aabb: { min, max }, axis }: CastleStairShaft, lowY: number, highY: number, at: Point3): number | null {
  if (at.x < min[0] || at.x > max[0] || at.z < min[2] || at.z > max[2]) return null;
  const progress = axis === 'x' ? (at.x - min[0]) / (max[0] - min[0]) : (at.z - min[2]) / (max[2] - min[2]);
  return lerp(lowY, highY, progress);
}

// --- Replaying inputs --------------------------------------------------------------------------------

export interface PendingInput {
  message: PlayerInputMessage;
  /** Where the prediction put the player after this input. */
  result: CharacterBody;
}

export type PlatformDelta = (body: CharacterBody) => Vec3 | null;

/** One input through the same controller the server uses (INV-03). */
export function predictStep(
  body: CharacterBody, message: PlayerInputMessage, heldItem: ItemRef | null, world: CollisionWorld,
  platform?: PlatformDelta,
): CharacterBody {
  const platformDelta = platform?.(body) ?? undefined;
  const { moveX, moveZ, yaw, sprint, crouch, dtMs } = message;
  const { x, y, z, posture } = stepCharacter(
    body, { moveX, moveZ, yaw, sprint, crouch, heldItem, ...(platformDelta && { platformDelta }) }, dtMs, world,
  );
  return { x, y, z, posture };
}

/** Starts from the server's position and repeats every input it has not acknowledged yet. */
export function replayInputs(
  from: CharacterBody, pending: readonly PendingInput[], lastAckInputSeq: number, heldItem: ItemRef | null,
  world: CollisionWorld, platform?: PlatformDelta,
): { body: CharacterBody; pending: PendingInput[] } {
  let body = from;
  const kept = pending.filter(({ message }) => message.seq > lastAckInputSeq).map(({ message }): PendingInput => {
    body = predictStep(body, message, heldItem, world, platform);
    return { message, result: body };
  });
  return { body, pending: kept };
}

// --- Controller ----------------------------------------------------------------------------------------

interface Ride { shaft: CastleStairShaft; from: StoreyPair; to: StoreyPair; progress: number; atMs: number }

/** Predicts the local player at display rate and corrects the prediction with every snapshot. */
export class LocalPlayerController {
  yaw = 0;
  pitch = 0;
  /** Predicted feet position and posture. */
  body: CharacterBody = { x: 0, y: 0, z: 0, posture: 'stand' };
  /** The last authoritative state of this player. */
  state: PlayerState | null = null;

  private seq = 0;
  private pending: PendingInput[] = [];
  private acknowledged: { seq: number; position: CharacterBody } | null = null;
  private world: CollisionWorld | null = null;
  private worldId = '';
  private unspentMs = 0;
  private intent: MoveIntent = IDLE_INTENT;
  private frozen = true;
  private eyeHeight = EYE_HEIGHT_STAND;
  /** Remaining visual distance between the shown and the predicted position. */
  private offset: Point3 = { x: 0, y: 0, z: 0 };
  private readonly flights = new Map<string, StoreyPair>();
  private ride: Ride | null = null;

  constructor(private readonly castle: CastleData = CASTLE_DATA) {}

  get isActive(): boolean {
    return !this.frozen;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get isCaptured(): boolean {
    return this.state?.capturedCellId != null;
  }

  get storey(): Storey {
    return storeyFromY(this.body.y);
  }

  get roomId(): string | null {
    const { x, z } = this.body;
    return findRoomAt(this.castle, [x, storeyFloorY(this.storey), z])?.id ?? null;
  }

  get isInTunnel(): boolean {
    const { x, y, z } = this.body;
    return this.castle.tunnels.some(({ aabb: { min, max } }) =>
      x >= min[0] && x <= max[0] && z >= min[2] && z <= max[2] && y >= min[1] - 0.1 && y <= max[1]);
  }

  /** Forgets everything about the previous match. Sequence numbers keep growing. */
  reset(): void {
    this.state = null;
    this.pending = [];
    this.acknowledged = null;
    this.world = null;
    this.worldId = '';
    this.unspentMs = 0;
    this.frozen = true;
    this.ride = null;
    this.flights.clear();
    this.offset = { x: 0, y: 0, z: 0 };
    this.eyeHeight = EYE_HEIGHT_STAND;
  }

  /** Mouse movement in radians: right and up are positive. Turning right lowers the yaw. */
  look(right: number, up: number): void {
    const yaw = this.yaw - right;
    this.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.pitch = clamp(this.pitch + up, -MAX_PITCH, MAX_PITCH);
  }

  /** Advances the prediction by one frame and returns the inputs to send. */
  update(dtMs: number, intent: MoveIntent, nowMs: number): PlayerInputMessage[] {
    const sent: PlayerInputMessage[] = [];
    if (!this.frozen && this.world) {
      this.intent = intent;
      this.unspentMs += clamp(dtMs, 0, MAX_MOVE_DT_MS);
      if (this.unspentMs >= MIN_INPUT_MS) {
        this.seq += 1;
        const message = this.message(this.seq, Math.min(this.unspentMs, MAX_MOVE_DT_MS));
        this.unspentMs = 0;
        this.body = predictStep(this.body, message, this.state?.heldItem ?? null, this.world, this.platformAt(nowMs));
        this.pending.push({ message, result: this.body });
        if (this.pending.length > MAX_PENDING) this.pending.shift();
        sent.push(message);
      }
    }
    const dt = dtMs / 1000;
    const decay = 1 - damp(CORRECTION_RATE, dt);
    this.offset = { x: this.offset.x * decay, y: this.offset.y * decay, z: this.offset.z * decay };
    this.eyeHeight = lerp(this.eyeHeight, EYE_HEIGHT[this.body.posture], damp(EYE_RATE, dt));
    return sent;
  }

  /** Where to draw the camera, including time that is not part of an input yet. */
  eye(nowMs: number): Point3 {
    let { body } = this;
    if (!this.frozen && this.world && this.unspentMs > 0) {
      body = predictStep(body, this.message(0, this.unspentMs), this.state?.heldItem ?? null, this.world, this.platformAt(nowMs));
    }
    return { x: body.x + this.offset.x, y: body.y + this.offset.y + this.eyeHeight, z: body.z + this.offset.z };
  }

  /** Reconciles the prediction with an authoritative snapshot. Returns true when it had to be corrected. */
  onSnapshot(snapshot: FilteredRoomState, nowMs: number): boolean {
    const me = snapshot.players.find(({ id }) => id === snapshot.viewerId) ?? null;
    this.trackStairs(snapshot.stairs, me, nowMs);
    const previous = this.state;
    this.state = me;
    this.frozen = !me || me.role !== 'player' || snapshot.phase !== 'in_match'
      || hasCrossedBridge(this.castle, snapshot, me);
    if (!me) return false;

    const key = worldKey(snapshot, me.capturedCellId);
    if (key !== this.worldId || !this.world) {
      this.world = buildPredictionWorld(this.castle, snapshot, me.capturedCellId);
      this.worldId = key;
    }

    const server: CharacterBody = { x: me.x, y: me.y, z: me.z, posture: me.posture };
    const ack = me.lastAckInputSeq;
    const match = this.pending.find(({ message }) => message.seq === ack);
    const predicted = match?.result ?? (this.acknowledged?.seq === ack ? this.acknowledged.position : null);
    const error = predicted ? distance3(predicted, server) : Infinity;
    if (error <= RECONCILE_DISTANCE) {
      this.acknowledged = { seq: ack, position: predicted! };
      this.pending = this.pending.filter(({ message }) => message.seq > ack);
      return false;
    }

    const shown = this.body;
    const replayed = replayInputs(server, this.pending, ack, me.heldItem, this.world, this.platformAt(nowMs));
    this.body = replayed.body;
    this.pending = replayed.pending;
    this.acknowledged = { seq: ack, position: server };
    const jump = distance3(shown, this.body);
    if (!previous || jump > SNAP_DISTANCE) {
      this.offset = { x: 0, y: 0, z: 0 };
      if (!previous) this.yaw = me.yaw;
    } else {
      this.offset = {
        x: this.offset.x + shown.x - this.body.x,
        y: this.offset.y + shown.y - this.body.y,
        z: this.offset.z + shown.z - this.body.z,
      };
    }
    return true;
  }

  private message(seq: number, dtMs: number): PlayerInputMessage {
    const { moveX, moveZ, sprint, crouch, flashlight } = this.intent;
    return { type: 'player_input', seq, dtMs, moveX, moveZ, yaw: this.yaw, pitch: this.pitch, sprint, crouch, flashlight };
  }

  /** Mirrors `StairScheduler`: whoever stands on a flight when it starts to move is carried along. */
  private trackStairs(stairs: readonly StairShaftState[], me: PlayerState | null, nowMs: number): void {
    for (const { id, phase, connection, nextConnection, progress } of stairs) {
      if (connection) this.flights.set(id, connection);
      const isRidden = this.ride?.shaft.id === id;
      if (phase !== 'shifting' || !nextConnection) {
        if (isRidden) this.ride = null;
        continue;
      }
      if (this.ride && isRidden) {
        Object.assign(this.ride, { progress, atMs: nowMs });
        continue;
      }
      const shaft = this.castle.stairShafts.find((candidate) => candidate.id === id);
      const from = this.flights.get(id);
      if (!shaft || !from || !me || me.capturedCellId !== null) continue;
      this.flights.delete(id); // Only people on it at the start are carried, so this is checked once.
      const ride: Ride = { shaft, from, to: nextConnection, progress, atMs: nowMs };
      const height = this.rideHeight(ride, me, nowMs);
      if (height !== null && Math.abs(height - me.y) <= MAX_STEP_HEIGHT) this.ride = ride;
    }
    if (this.ride && (!me || me.capturedCellId !== null)) this.ride = null;
  }

  private rideHeight({ shaft, from, to, progress, atMs }: Ride, at: Point3, nowMs: number): number | null {
    const t = clamp(progress + (nowMs - atMs) / STAIR_SHIFT_MS, 0, 1);
    const height = (end: 0 | 1): number => lerp(storeyFloorY(from[end]), storeyFloorY(to[end]), t);
    return flightHeight(shaft, height(0), height(1), at);
  }

  private platformAt(nowMs: number): PlatformDelta | undefined {
    const { ride } = this;
    if (!ride) return undefined;
    return (body) => {
      const height = this.rideHeight(ride, body, nowMs);
      return height === null ? null : [0, height - body.y, 0];
    };
  }
}
