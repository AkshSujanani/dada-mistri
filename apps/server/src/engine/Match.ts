import {
  aabbCenter, buildNavGraph, createCollisionWorld, defaultStairConnections, isHeavyCargoKind, storeyFloorY, storeyFromY,
  type Aabb, type CastleData, type CollisionWorld, type DoorId, type ItemKind, type ItemRef, type ItemSpawnPoint,
  type KeyId, type NavAgent, type NavGraph, type PlayerState, type RoomConfig, type ServerToClientEvent, type Storey,
  type StoreyPair, type Vec3, type WorldItemState,
} from '@dada-mistri/shared';
import { roomOfFeet } from '../util/geometry.js';
import { Rng } from '../util/rng.js';
import type { SanitizedInput } from './InputValidator.js';
import { NoiseSystem } from './NoiseSystem.js';

export const FULL_HEALTH = 100;
/** A player who just respawned or broke out cannot be caught again straight away. */
export const RESPAWN_IMMUNITY_MS = 3000;

/** A survivor plus everything about them that only the server knows. */
export interface MatchPlayer {
  readonly state: PlayerState;
  /** False once they disconnected. There is no reconnect, so this never goes back to true. */
  connected: boolean;
  /** Crossed the finished bridge (Escape). */
  escaped: boolean;
  roomId: string | null;
  tunnelId: string | null;
  flashlight: boolean;
  crouching: boolean;
  sprinting: boolean;
  /** Horizontal metres per second over the last tick. */
  speed: number;
  health: number;
  staggerUntilMs: number;
  immuneUntilMs: number;
  inputs: SanitizedInput[];
  lastQueuedSeq: number;
  /** Simulated time this player may still spend, which stops speed hacks. */
  moveBudgetMs: number;
  nextFootstepAtMs: number;
}

export type Audience = 'all' | 'players' | 'spectators' | readonly string[];

export interface MatchOutcome {
  winnerIds: string[];
  reason: string;
}

export interface MatchOptions {
  castle: CastleData;
  config: RoomConfig;
  players: ReadonlyArray<{ id: string; name: string; isAdmin: boolean }>;
  seed: number;
  nowMs: number;
  send?: (event: ServerToClientEvent, audience: Audience) => void;
  onEliminated?: (playerId: string) => void;
}

/** In the fight and not yet across the bridge. Includes players sealed in a cell. */
export const isPlaying = (player: MatchPlayer): boolean =>
  player.connected && !player.escaped && player.state.role === 'player';

export const isFree = (player: MatchPlayer): boolean => isPlaying(player) && player.state.capturedCellId === null;

/** The mutable state of one match, shared by every subsystem. Rules live in the subsystems. */
export class Match {
  readonly castle: CastleData;
  readonly config: RoomConfig;
  readonly rng: Rng;
  readonly noise: NoiseSystem;
  readonly players = new Map<string, MatchPlayer>();
  readonly items = new Map<string, WorldItemState>();
  readonly startedAtMs: number;
  readonly starterCount: number;
  nowMs: number;
  tick = 0;
  /** In the order they were locked (Survival). */
  lockedStoreys: Storey[] = [];
  warningStorey: Storey | null = null;
  readonly closedDoors = new Set<DoorId>(['door_1', 'door_2']);
  /** True while the collapsed bridge leaves an open chasm on storey 1 (Escape). */
  chasmOpen = false;
  stairConnections: ReadonlyMap<string, StoreyPair | null>;
  world!: CollisionWorld;
  /** Walls and shut doors: what stops sight and thrown objects. */
  opaque!: readonly Aabb[];
  /** Players eliminated during the current tick, to resolve simultaneous defeats. */
  eliminatedThisTick: string[] = [];
  outcome: MatchOutcome | null = null;
  /** Escape keys are tracked by KeyFlightScheduler instead of `items`. */
  onKeyDropped: ((keyId: KeyId, player: MatchPlayer) => void) | null = null;

  private readonly sendEvent: (event: ServerToClientEvent, audience: Audience) => void;
  private readonly onEliminated: (playerId: string) => void;
  private readonly navGraphs = new Map<NavAgent, NavGraph>();
  private nextEntityNumber = 1;

  constructor(options: MatchOptions) {
    this.castle = options.castle;
    this.config = options.config;
    this.rng = new Rng(options.seed);
    this.nowMs = options.nowMs;
    this.startedAtMs = options.nowMs;
    this.starterCount = options.players.length;
    this.sendEvent = options.send ?? (() => {});
    this.onEliminated = options.onEliminated ?? (() => {});
    this.noise = new NoiseSystem(this);
    this.stairConnections = defaultStairConnections(this.castle.stairShafts);
    this.rebuildWorld();
    for (const { id, name, isAdmin } of options.players) {
      this.players.set(id, {
        state: {
          id, name, isAdmin, role: 'player', storey: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, posture: 'stand',
          livesRemaining: this.config.catchRule === 'two_strikes' ? 2 : 1,
          capturedCellId: null, heldItem: null, dustBlindUntilMs: 0, lastAckInputSeq: 0,
        },
        connected: true, escaped: false, roomId: null, tunnelId: null, flashlight: false, crouching: false,
        sprinting: false, speed: 0, health: FULL_HEALTH, staggerUntilMs: 0, immuneUntilMs: 0, inputs: [],
        lastQueuedSeq: 0, moveBudgetMs: 0, nextFootstepAtMs: 0,
      });
    }
  }

  send(event: ServerToClientEvent, audience: Audience): void {
    this.sendEvent(event, audience);
  }

  playing(): MatchPlayer[] {
    return [...this.players.values()].filter(isPlaying);
  }

  free(): MatchPlayer[] {
    return [...this.players.values()].filter(isFree);
  }

  openStoreys(): Storey[] {
    return ([1, 2, 3, 4, 5] as Storey[]).filter((storey) => !this.lockedStoreys.includes(storey));
  }

  /** Open storeys that are not about to be locked, or the open ones when nothing else is left. */
  safeStoreys(): Storey[] {
    const open = this.openStoreys();
    const safe = open.filter((storey) => storey !== this.warningStorey);
    return safe.length > 0 ? safe : open;
  }

  // --- Geometry ------------------------------------------------------------------------------

  setStairConnections(connections: ReadonlyMap<string, StoreyPair | null>): void {
    this.stairConnections = connections;
    this.rebuildWorld();
  }

  openDoor(doorId: DoorId): void {
    this.closedDoors.delete(doorId);
    this.rebuildWorld();
  }

  setChasmOpen(open: boolean): void {
    this.chasmOpen = open;
    this.rebuildWorld();
  }

  /** Cached until a stair flight or a door changes. */
  navGraph(agent: NavAgent): NavGraph {
    let graph = this.navGraphs.get(agent);
    if (!graph) {
      graph = buildNavGraph(this.castle, {
        agent, stairConnections: this.stairConnections, closedDoors: [...this.closedDoors],
      });
      this.navGraphs.set(agent, graph);
    }
    return graph;
  }

  private rebuildWorld(): void {
    const closedDoors = [...this.closedDoors];
    const world = createCollisionWorld(this.castle, { stairConnections: this.stairConnections, closedDoors });
    this.opaque = world.solids;
    this.world = this.chasmOpen ? { ...world, solids: [...world.solids, this.castle.bridgeSite.aabb] } : world;
    this.navGraphs.clear();
  }

  // --- Players -------------------------------------------------------------------------------

  placePlayer(player: MatchPlayer, [x, y, z]: Vec3): void {
    Object.assign(player.state, { x, y, z, storey: storeyFromY(y), posture: 'stand' });
    player.speed = 0;
    player.tunnelId = null;
    player.roomId = roomOfFeet(this.castle, { x, y, z })?.id ?? null;
  }

  /** Puts a defeated player back on a random storey that is still open. */
  respawn(player: MatchPlayer): void {
    const storey = this.rng.pick(this.safeStoreys());
    this.placePlayer(player, this.rng.pick(this.castle.spawns.players.filter((spawn) => spawn.storey === storey)).position);
    this.revive(player);
  }

  revive(player: MatchPlayer): void {
    player.state.capturedCellId = null;
    player.health = FULL_HEALTH;
    player.immuneUntilMs = this.nowMs + RESPAWN_IMMUNITY_MS;
  }

  /** Picks a cell on a safe storey, empty if possible, and locks the player in. */
  sealInCell(player: MatchPlayer): string {
    const taken = new Set([...this.players.values()].map(({ state }) => state.capturedCellId));
    const safe = this.safeStoreys();
    const cells = this.castle.cells.filter((cell) => safe.includes(cell.storey));
    const empty = cells.filter((cell) => !taken.has(cell.id));
    const cell = this.rng.pick(empty.length > 0 ? empty : cells.length > 0 ? cells : this.castle.cells);
    const [x, , z] = aabbCenter(cell.aabb);
    this.placePlayer(player, [x, storeyFloorY(cell.storey), z]);
    player.state.capturedCellId = cell.id;
    return cell.id;
  }

  /** Moves a player to `eliminated_spectator`, which never uses up a lobby spectator seat (INV-01). */
  eliminate(player: MatchPlayer): void {
    if (player.state.role !== 'player') return;
    this.dropHeldItem(player);
    player.state.role = 'eliminated_spectator';
    player.state.livesRemaining = 0;
    player.state.capturedCellId = null;
    player.inputs = [];
    this.eliminatedThisTick.push(player.state.id);
    this.onEliminated(player.state.id);
  }

  // --- Items ---------------------------------------------------------------------------------

  createItem(kind: ItemKind): ItemRef {
    const entityId = `${kind}#${this.nextEntityNumber}`;
    this.nextEntityNumber += 1;
    return { entityId, kind, isHeavyCargo: isHeavyCargoKind(kind) };
  }

  placeItem(item: ItemRef, position: { x: number; y: number; z: number }): void {
    const storey = storeyFromY(position.y);
    this.items.set(item.entityId, {
      entityId: item.entityId, kind: item.kind, isHeavyCargo: item.isHeavyCargo,
      storey, x: position.x, y: storeyFloorY(storey), z: position.z,
    });
  }

  /** Spawns one item per kind, each at a different free point. Heavy cargo avoids tunnel-only rooms. */
  scatterItems(kinds: readonly ItemKind[], accepts: (spawn: ItemSpawnPoint) => boolean = () => true): void {
    const isTaken = (spawn: ItemSpawnPoint): boolean => [...this.items.values()].some((item) =>
      item.x === spawn.position[0] && item.z === spawn.position[2] && item.storey === spawn.storey);
    const points = this.rng.shuffle(this.castle.spawns.items.filter((spawn) => accepts(spawn) && !isTaken(spawn)));
    for (const kind of kinds) {
      const index = points.findIndex((spawn) => spawn.allowsHeavyCargo || !isHeavyCargoKind(kind));
      const [spawn] = index < 0 ? [] : points.splice(index, 1);
      if (!spawn) return;
      const [x, y, z] = spawn.position;
      this.placeItem(this.createItem(kind), { x, y, z });
    }
  }

  /** Leaves whatever the player holds on the floor where they are. */
  dropHeldItem(player: MatchPlayer): void {
    const item = player.state.heldItem;
    if (!item) return;
    player.state.heldItem = null;
    if (item.kind === 'key_1' || item.kind === 'key_2') this.onKeyDropped?.(item.kind, player);
    else this.placeItem(item, player.state);
  }
}
