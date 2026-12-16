import {
  CASTLE_BOUNDS, TICK_MS, aabbCenter, isPuzzleAttempt, storeyFloorY,
  type Aabb, type BridgeSupplies, type DoorId, type EscapeModeState, type HoseState, type ItemKind, type KeyId,
} from '@dada-mistri/shared';
import type { AiModifiers } from '../ai/DadaMistriAI.js';
import { canReachFixture, canReachPoint, hasFreeHand } from '../engine/InputValidator.js';
import { isFree, isPlaying, type Match, type MatchPlayer } from '../engine/Match.js';
import { STILL_SPEED } from '../engine/MovementSystem.js';
import { PuzzleEngine } from '../puzzles/PuzzleEngine.js';
import { KeyFlightScheduler } from '../world/KeyFlightScheduler.js';
import { AntiCamp } from './AntiCamp.js';
import { spawnPlayers, type InteractMessage, type ModeController, type PuzzleSubmitMessage } from './ModeController.js';

/** Time one player needs to build the whole bridge. Every extra builder adds half as much again. */
export const BRIDGE_BUILD_MS = 60_000;
const EXTRA_BUILDER_SHARE = 0.5;
const BRIDGE_NOISE_INTERVAL_MS = 1000;
/** After the first player is across, the rest have this long to follow. */
export const ESCAPE_GRACE_MS = 20_000;
/** How much of a bridge site that ends at the north wall counts as its far side. */
const EXIT_DEPTH = 1;
const CELL_UNLOCK_LOUDNESS = 50;

const SUPPLIES = ['bricks', 'cement', 'mason_tools'] as const satisfies ReadonlyArray<keyof BridgeSupplies & ItemKind>;
/** Two of everything that is used up, so one badly placed stack does not stall the team. */
const ESCAPE_ITEMS: readonly ItemKind[] = ['bricks', 'bricks', 'cement', 'cement', 'mason_tools', 'mason_tools', 'hose'];
const DECOY_ITEMS: readonly ItemKind[] = [
  'throw_brick', 'throw_brick', 'throw_bucket', 'throw_bucket', 'throw_bottle', 'throw_bottle', 'throw_bottle',
  'dust_pouch', 'dust_pouch', 'sound_bait', 'sound_bait',
];
const KEY_FOR_DOOR: Readonly<Record<DoorId, KeyId>> = { door_1: 'key_1', door_2: 'key_2' };
const DOOR_IDS: readonly DoorId[] = ['door_1', 'door_2'];

export class EscapeModeController implements ModeController {
  readonly keys: KeyFlightScheduler;
  readonly puzzles: PuzzleEngine;
  private readonly keyInserted: Record<DoorId, boolean> = { door_1: false, door_2: false };
  private readonly unlocked: Record<DoorId, boolean> = { door_1: false, door_2: false };
  private hoseState: HoseState = 'unattached';
  private faucetValveOpen = false;
  private readonly delivered: BridgeSupplies = { bricks: false, cement: false, mason_tools: false };
  private progress = 0;
  private nextBridgeNoiseAtMs = 0;
  private firstEscapeAtMs: number | null = null;
  private readonly builders = new Set<string>();
  /** Players looking at each puzzle, who get the new prompt whenever it changes. */
  private readonly solvers: Record<DoorId, Set<string>> = { door_1: new Set(), door_2: new Set() };
  private readonly antiCamp: AntiCamp;

  constructor(private readonly match: Match) {
    this.keys = new KeyFlightScheduler(match);
    this.puzzles = new PuzzleEngine(match.rng, match.nowMs);
    this.antiCamp = new AntiCamp(match);
    match.onKeyDropped = (keyId, player) => this.keys.drop(keyId, player);
    match.setChasmOpen(true);
  }

  start(): void {
    const { match } = this;
    spawnPlayers(match, [match.rng.pick([2, 3, 4] as const)]);
    match.scatterItems(ESCAPE_ITEMS, (spawn) => spawn.storey > 1);
    match.scatterItems(DECOY_ITEMS);
  }

  tick(): void {
    this.keys.tick();
    this.forgetDepartedSolvers();
    for (const doorId of this.puzzles.mutateIdle(this.match.nowMs)) this.sendPrompt(doorId);
    this.build();
    // IDEA.md section 6: nobody may hide in a tunnel for ever.
    this.antiCamp.tick((player) => isFree(player) && player.tunnelId !== null);
    this.checkExit();
  }

  getState(): EscapeModeState {
    const door = (id: DoorId): EscapeModeState['doors'][DoorId] => {
      const { prompt, version, solved } = this.puzzles.get(id);
      return {
        id, keyInserted: this.keyInserted[id], puzzleSolved: solved, unlocked: this.unlocked[id],
        puzzleType: prompt.type, puzzleVersion: version,
      };
    };
    return {
      mode: 'escape',
      keys: { key_1: { ...this.keys.keys.key_1 }, key_2: { ...this.keys.keys.key_2 } },
      doors: { door_1: door('door_1'), door_2: door('door_2') },
      hoseState: this.hoseState,
      faucetValveOpen: this.faucetValveOpen,
      suppliesDelivered: { ...this.delivered },
      bridgeProgress: this.progress,
    };
  }

  /** He keeps closer to the keys and the courtyard, and speeds up as the bridge nears completion. */
  aiModifiers(): AiModifiers {
    const { castle } = this.match;
    const [x, , z] = aabbCenter(castle.bridgeSite.aabb);
    const courtyard = castle.rooms.find(({ storey, aabb }) =>
      storey === 1 && x >= aabb.min[0] && x <= aabb.max[0] && z >= aabb.min[2] && z <= aabb.max[2]);
    const keyRooms = Object.values(this.keys.keys).flatMap(({ roomId, status }) => (roomId && status === 'hidden' ? [roomId] : []));
    const scale = 1 + 0.3 * (this.progress / 100);
    return {
      hearing: scale, speed: scale, phaseCooldown: 1 / scale,
      patrolRoomIds: courtyard ? [...keyRooms, courtyard.id] : keyRooms,
    };
  }

  canCatch(player: MatchPlayer): boolean {
    return isFree(player) && this.match.nowMs >= player.immuneUntilMs;
  }

  onPlayerCaught(player: MatchPlayer): void {
    if (!isFree(player)) return;
    const { match } = this;
    match.dropHeldItem(player);
    this.builders.delete(player.state.id);
    let cellId: string | null = null;
    if (match.config.catchRule === 'capture_cell') {
      cellId = match.sealInCell(player);
    } else {
      player.state.livesRemaining -= 1;
      if (player.state.livesRemaining <= 0) {
        match.eliminate(player);
      } else {
        // The first strike wakes them up in a holding cell whose door stands open.
        match.sealInCell(player);
        match.revive(player);
      }
    }
    match.send({
      type: 'player_caught', playerId: player.state.id, mode: match.config.catchRule, cellId,
      eliminated: player.state.role !== 'player',
    }, 'all');
  }

  /** Escape cells only open from the outside. */
  struggle(): void {}

  onStairShift(): void {
    for (const doorId of DOOR_IDS) {
      if (this.puzzles.mutate(doorId, this.match.nowMs)) this.sendPrompt(doorId);
    }
  }

  interact(player: MatchPlayer, { action, targetId }: InteractMessage): boolean {
    const { castle } = this.match;
    if (action === 'pickup' && (targetId === 'key_1' || targetId === 'key_2')) {
      this.takeKey(player, targetId);
      return true;
    }
    if (action !== 'use') return false;
    const door = castle.doors.find(({ id, doorId }) => targetId === id || targetId === doorId);
    const cell = castle.cells.find(({ id }) => id === targetId);
    if (door) this.useFixture(player, door.aabb, () => this.useDoor(player, door.doorId));
    else if (cell) this.useFixture(player, cell.aabb, () => this.openCell(player, cell.id));
    else if (targetId === castle.faucetSocket.id) this.useFixture(player, castle.faucetSocket.aabb, () => this.useFaucet(player));
    else if (targetId === castle.bridgeSite.id) this.useFixture(player, castle.bridgeSite.aabb, () => this.useBridgeSite(player));
    else return false;
    return true;
  }

  submitPuzzle(player: MatchPlayer, { doorId, payload }: PuzzleSubmitMessage): void {
    const { match } = this;
    const door = match.castle.doors.find((candidate) => candidate.doorId === doorId);
    // `isPuzzleAttempt` only checks the shape. A malformed payload is not a wrong answer.
    if (!door || !isPuzzleAttempt(payload) || this.puzzles.get(doorId).solved) return;
    if (!isFree(player) || !canReachFixture(match, player, door.aabb)) return;
    const accepted = this.puzzles.submit(doorId, payload, match.nowMs);
    match.send({ type: 'puzzle_result', doorId, accepted, mutated: !accepted }, [player.state.id]);
    if (accepted) {
      this.unlockIfReady(doorId);
      return;
    }
    const [x, , z] = aabbCenter(door.aabb);
    match.noise.emit({ kind: 'puzzle_alarm', at: { x, y: storeyFloorY(door.storey), z }, sourceId: door.id });
    this.solvers[doorId].add(player.state.id);
    this.sendPrompt(doorId);
  }

  private useFixture(player: MatchPlayer, box: Aabb, use: () => void): void {
    if (isFree(player) && canReachFixture(this.match, player, box)) use();
  }

  private takeKey(player: MatchPlayer, keyId: KeyId): void {
    const key = this.keys.keys[keyId];
    if (!isFree(player) || !hasFreeHand(player) || !key.canPickup || !canReachPoint(this.match, player, key)) return;
    if (this.keys.pickUp(keyId, player)) player.state.heldItem = { entityId: keyId, kind: keyId, isHeavyCargo: false };
  }

  private useDoor(player: MatchPlayer, doorId: DoorId): void {
    if (this.unlocked[doorId]) return;
    const keyId = KEY_FOR_DOOR[doorId];
    if (player.state.heldItem?.kind === keyId) {
      player.state.heldItem = null;
      this.keys.use(keyId);
      this.keyInserted[doorId] = true;
      this.unlockIfReady(doorId);
    }
    if (this.puzzles.get(doorId).solved) return;
    this.puzzles.touch(doorId, this.match.nowMs);
    this.solvers[doorId].add(player.state.id);
    this.sendPrompt(doorId, [player.state.id]);
  }

  private unlockIfReady(doorId: DoorId): void {
    if (!this.keyInserted[doorId] || !this.puzzles.get(doorId).solved) return;
    this.unlocked[doorId] = true;
    this.solvers[doorId].clear();
    this.match.openDoor(doorId);
  }

  private openCell(rescuer: MatchPlayer, cellId: string): void {
    const { match } = this;
    const prisoners = [...match.players.values()].filter((player) => isPlaying(player) && player.state.capturedCellId === cellId);
    if (prisoners.length === 0) return;
    for (const prisoner of prisoners) match.revive(prisoner);
    match.noise.emit({ kind: 'door_slam', at: rescuer.state, loudness: CELL_UNLOCK_LOUDNESS, sourceId: rescuer.state.id });
  }

  private useFaucet(player: MatchPlayer): void {
    if (!this.unlocked.door_1 || !this.unlocked.door_2) return;
    if (this.hoseState === 'unattached') {
      // The player keeps holding the free end, which they now have to bring to the bridge.
      if (player.state.heldItem?.kind === 'hose') this.hoseState = 'attached_to_faucet';
    } else {
      this.faucetValveOpen = true;
    }
  }

  private useBridgeSite(player: MatchPlayer): void {
    const item = player.state.heldItem;
    const supply = SUPPLIES.find((kind) => kind === item?.kind);
    if (supply && !this.delivered[supply]) {
      this.delivered[supply] = true;
      player.state.heldItem = null;
    } else if (item?.kind === 'hose' && this.hoseState === 'attached_to_faucet') {
      this.hoseState = 'connected_to_bridge';
      player.state.heldItem = null;
    } else if (this.canBuild()) {
      this.builders.add(player.state.id);
    }
  }

  private canBuild(): boolean {
    return this.progress < 100 && this.faucetValveOpen && this.hoseState === 'connected_to_bridge'
      && SUPPLIES.every((kind) => this.delivered[kind]);
  }

  /** One `use` starts the work. It goes on until the builder walks off, is caught or finishes. */
  private build(): void {
    const { match } = this;
    const site = match.castle.bridgeSite;
    for (const id of this.builders) {
      const player = match.players.get(id);
      const isWorking = player && isFree(player) && player.speed < STILL_SPEED && canReachFixture(match, player, site.aabb);
      if (!isWorking || !this.canBuild()) this.builders.delete(id);
    }
    if (this.builders.size === 0) return;
    const crew = 1 + (this.builders.size - 1) * EXTRA_BUILDER_SHARE;
    this.progress = Math.min(this.progress + (TICK_MS / BRIDGE_BUILD_MS) * 100 * crew, 100);
    if (match.nowMs >= this.nextBridgeNoiseAtMs) {
      this.nextBridgeNoiseAtMs = match.nowMs + BRIDGE_NOISE_INTERVAL_MS;
      const [x, , z] = aabbCenter(site.aabb);
      match.noise.emit({ kind: 'bridge_build', at: { x, y: storeyFloorY(site.storey), z }, sourceId: site.id });
    }
    if (this.progress >= 100 - 1e-6) {
      this.progress = 100;
      this.builders.clear();
      match.setChasmOpen(false);
    }
  }

  private checkExit(): void {
    const { match } = this;
    if (this.progress >= 100) {
      for (const player of match.free()) {
        if (!this.isAcross(player)) continue;
        match.dropHeldItem(player);
        player.escaped = true;
        this.firstEscapeAtMs ??= match.nowMs;
      }
    }
    const escaped = [...match.players.values()].filter((player) => player.escaped).map(({ state }) => state.id);
    const nobodyLeft = match.free().length === 0;
    if (this.firstEscapeAtMs !== null) {
      if (nobodyLeft || match.nowMs >= this.firstEscapeAtMs + ESCAPE_GRACE_MS) {
        match.outcome = { winnerIds: escaped, reason: 'escaped' };
      }
    } else if (nobodyLeft) {
      match.outcome = { winnerIds: [], reason: 'all_caught' };
    }
  }

  /**
   * The exit is on the side of the bridge nearest the outer wall. A southern (+Z) site has a landing
   * behind it, so players must be off the bridge. A northern (-Z) site reaches up to the wall itself,
   * which leaves only the end of the bridge to stand on.
   */
  private isAcross({ state: { storey, x, z } }: MatchPlayer): boolean {
    const { aabb } = this.match.castle.bridgeSite;
    const { min, max } = aabb;
    if (storey !== 1 || x < min[0] || x > max[0]) return false;
    const isSouthern = aabbCenter(aabb)[2] >= aabbCenter(CASTLE_BOUNDS)[2];
    return isSouthern ? z >= max[2] : z <= min[2] + EXIT_DEPTH;
  }

  private forgetDepartedSolvers(): void {
    const { match } = this;
    for (const door of match.castle.doors) {
      for (const id of this.solvers[door.doorId]) {
        const player = match.players.get(id);
        if (!player || !isFree(player) || !canReachFixture(match, player, door.aabb)) this.solvers[door.doorId].delete(id);
      }
    }
  }

  private sendPrompt(doorId: DoorId, to: string[] = [...this.solvers[doorId]]): void {
    if (to.length === 0) return;
    const { prompt, version } = this.puzzles.get(doorId);
    this.match.send({ type: 'puzzle_prompt', doorId, version, puzzleType: prompt.type, promptData: prompt }, to);
  }
}
