import { TICK_MS } from '@dada-mistri/shared';
import { DadaMistriAI } from '../ai/DadaMistriAI.js';
import { EscapeModeController } from '../modes/EscapeModeController.js';
import type { ModeController } from '../modes/ModeController.js';
import { SurvivalModeController } from '../modes/SurvivalModeController.js';
import { distance3 } from '../util/geometry.js';
import { FurnitureManager } from '../world/FurnitureManager.js';
import { StairScheduler } from '../world/StairScheduler.js';
import { ActionSystem, type ActionMessage } from './ActionSystem.js';
import { Match, type MatchOptions } from './Match.js';
import { MovementSystem } from './MovementSystem.js';

/** Further behind than this (a suspended process, say) the clock jumps instead of replaying ticks. */
const MAX_CATCH_UP_MS = 1000;

export interface LoopHooks {
  /** Step 7: send every viewer their filtered snapshot. */
  onBroadcast: () => void;
  onEnded: () => void;
  onCrashed: (error: unknown) => void;
}

/** One match running at a fixed 20 Hz (INV-03). Tests call `step` directly instead of `start`. */
export class SimulationLoop {
  readonly match: Match;
  readonly mode: ModeController;
  readonly stairs: StairScheduler;
  readonly furniture: FurnitureManager;
  readonly dada: DadaMistriAI;
  private readonly movement: MovementSystem;
  private readonly actions: ActionSystem;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: MatchOptions, private readonly hooks: Partial<LoopHooks> = {}) {
    const match = new Match(options);
    this.match = match;
    this.stairs = new StairScheduler(match, () => this.mode.onStairShift());
    this.furniture = new FurnitureManager(match);
    this.mode = match.config.mode === 'escape' ? new EscapeModeController(match) : new SurvivalModeController(match, this.stairs);
    this.mode.start();
    this.dada = new DadaMistriAI(match, this.mode, this.pickDadaSpawn());
    this.movement = new MovementSystem(match, this.stairs);
    this.actions = new ActionSystem(match, this.furniture, this.mode);
  }

  enqueue(playerId: string, message: ActionMessage): void {
    this.actions.enqueue(playerId, message);
  }

  /** Takes a player out of the match for good. Whatever they held stays where they stood (INV-02). */
  disconnect(playerId: string): void {
    const player = this.match.players.get(playerId);
    if (!player?.connected) return;
    this.match.dropHeldItem(player);
    player.connected = false;
  }

  /** One tick, in the order fixed by ARCHITECTURE.md section 5.1. */
  step(): void {
    const { match } = this;
    if (match.outcome) return;
    match.tick += 1;
    match.nowMs += TICK_MS;
    match.eliminatedThisTick = [];
    // 1. Input drain and movement
    this.movement.tick();
    this.actions.tick();
    // 2. Furniture and props
    this.furniture.tick();
    // 3. Noise
    match.noise.aggregate();
    // 4. Dada Mistri
    this.dada.tick();
    // 5. Stairs
    this.stairs.tick();
    // 6. Mode rules
    this.mode.tick();
    // 7. Broadcast
    this.hooks.onBroadcast?.();
    if (match.outcome) {
      this.stop();
      this.hooks.onEnded?.();
    }
  }

  start(): void {
    this.timer ??= setInterval(() => this.catchUp(), TICK_MS / 2);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private catchUp(): void {
    const { match } = this;
    try {
      const behind = Date.now() - match.nowMs;
      if (behind > MAX_CATCH_UP_MS) match.nowMs += behind - TICK_MS;
      while (this.timer && Date.now() - match.nowMs >= TICK_MS) this.step();
    } catch (error) {
      this.stop();
      this.hooks.onCrashed?.(error);
    }
  }

  /** As far from the nearest player as possible, preferably on a storey without any. */
  private pickDadaSpawn(): Match['castle']['spawns']['dada'][number] {
    const { castle, rng } = this.match;
    const players = this.match.playing().map(({ state }) => state);
    const occupied = new Set(players.map(({ storey }) => storey));
    const empty = castle.spawns.dada.filter(({ storey }) => !occupied.has(storey));
    if (empty.length > 0) return rng.pick(empty);
    const clearance = ({ position: [x, y, z] }: (typeof empty)[number]): number =>
      Math.min(...players.map((player) => distance3(player, { x, y, z })));
    return castle.spawns.dada.reduce((best, spawn) => (clearance(spawn) > clearance(best) ? spawn : best));
  }
}
