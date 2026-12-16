import {
  CAPTURE_STRUGGLE_LOUDNESS, type ItemKind, type Storey, type SurvivalModeState,
} from '@dada-mistri/shared';
import type { AiModifiers } from '../ai/DadaMistriAI.js';
import { isFree, isPlaying, type Match, type MatchPlayer } from '../engine/Match.js';
import type { StairScheduler } from '../world/StairScheduler.js';
import { AntiCamp } from './AntiCamp.js';
import { spawnPlayers, type ModeController } from './ModeController.js';

/** Outer floors first. Storey 3 stays open as the final arena. */
export const LOCKDOWN_ORDER: readonly Storey[] = [5, 1, 4, 2];
export const LOCKDOWN_WARNING_MS = 15_000;
export const LOCKDOWN_INTERVAL_MS = { normal: [75_000, 90_000], turbo: [45_000, 60_000] } as const;
/** Long enough for all four lockdowns plus the final 90 seconds. */
export const MATCH_LENGTH_MS = { normal: 450_000, turbo: 330_000 } as const;
export const SUDDEN_DEATH_MS = 90_000;
export const SUDDEN_DEATH_PLAYERS = 3;
const SUDDEN_DEATH_LOCKDOWN_MS = 20_000;

const FOG_DAMAGE_PER_SECOND = 8;
const FOG_TICK_MS = 500;
const FOG_COUGH_MS = 1500;

export const STRUGGLES_TO_ESCAPE = 25;
/** Faster lock-picking than this is ignored, so a macro is no better than a fast hand. */
export const STRUGGLE_MIN_INTERVAL_MS = 150;
/** A sealed player who is still inside after this long is out. */
export const CELL_WINDOW_MS = 60_000;
/** Dada Mistri cannot finish off a freshly sealed player at once. */
export const CELL_GRACE_MS = 8000;

const ITEMS: readonly ItemKind[] = [
  ...Array<ItemKind>(9).fill('throw_brick'), ...Array<ItemKind>(7).fill('throw_bucket'),
  ...Array<ItemKind>(9).fill('throw_bottle'), ...Array<ItemKind>(6).fill('dust_pouch'),
  ...Array<ItemKind>(4).fill('sound_bait'),
];

interface Sentence { sealedAtMs: number; struggles: number; lastStruggleAtMs: number }

export class SurvivalModeController implements ModeController {
  private readonly matchEndsAtMs: number;
  private nextLockdownAtMs: number | null;
  private suddenDeath = false;
  private fogTickAtMs = 0;
  private readonly nextCoughAtMs = new Map<string, number>();
  private readonly sentences = new Map<string, Sentence>();
  private readonly antiCamp: AntiCamp;

  constructor(private readonly match: Match, private readonly stairs: Pick<StairScheduler, 'freeze'>) {
    this.matchEndsAtMs = match.nowMs + MATCH_LENGTH_MS[match.config.survivalFogSpeed];
    this.nextLockdownAtMs = match.nowMs + this.lockdownInterval();
    this.antiCamp = new AntiCamp(match);
  }

  start(): void {
    spawnPlayers(this.match, this.match.rng.shuffle([1, 2, 3, 4, 5] as const));
    this.match.scatterItems(ITEMS);
  }

  tick(): void {
    this.advanceLockdown();
    this.applyFog();
    this.checkSentences();
    this.antiCamp.tick(isFree);
    this.checkSuddenDeath();
    this.checkWinner();
  }

  getState(): SurvivalModeState {
    const { warningStorey, lockedStoreys } = this.match;
    return {
      mode: 'survival',
      matchEndsAtMs: this.matchEndsAtMs,
      lockedStoreys: [...lockedStoreys],
      warningStorey,
      warningEndsAtMs: warningStorey === null ? null : this.nextLockdownAtMs,
      nextLockdownAtMs: this.nextLockdownAtMs,
      suddenDeath: this.suddenDeath,
      alivePlayerCount: this.match.playing().length,
    };
  }

  /** He gets worse every minute, and twice as bad in sudden death. */
  aiModifiers(): AiModifiers {
    const minutes = Math.floor((this.match.nowMs - this.match.startedAtMs) / 60_000);
    const scale = (1 + 0.05 * minutes) * (this.suddenDeath ? 2 : 1);
    return { hearing: scale, speed: scale, phaseCooldown: 1 / scale, patrolRoomIds: [] };
  }

  canCatch(player: MatchPlayer): boolean {
    if (!isPlaying(player) || this.match.nowMs < player.immuneUntilMs) return false;
    const sentence = this.sentences.get(player.state.id);
    return player.state.capturedCellId === null
      || (sentence !== undefined && this.match.nowMs >= sentence.sealedAtMs + CELL_GRACE_MS);
  }

  onPlayerCaught(player: MatchPlayer): void {
    if (!isPlaying(player)) return;
    const { match } = this;
    match.dropHeldItem(player);
    if (match.config.catchRule === 'two_strikes') {
      this.takeStrike(player);
      return;
    }
    if (player.state.capturedCellId !== null) {
      this.eliminate(player); // Found in the cell before breaking out.
      return;
    }
    const cellId = match.sealInCell(player);
    this.sentences.set(player.state.id, { sealedAtMs: match.nowMs, struggles: 0, lastStruggleAtMs: -Infinity });
    this.announce(player, cellId, false);
  }

  struggle(player: MatchPlayer): void {
    const { match } = this;
    const sentence = this.sentences.get(player.state.id);
    if (!sentence || player.state.capturedCellId === null) return;
    if (match.nowMs - sentence.lastStruggleAtMs < STRUGGLE_MIN_INTERVAL_MS) return;
    sentence.lastStruggleAtMs = match.nowMs;
    sentence.struggles += 1;
    match.noise.emit({
      kind: 'kick_debris', at: player.state, loudness: CAPTURE_STRUGGLE_LOUDNESS, sourceId: player.state.id,
    });
    if (sentence.struggles < STRUGGLES_TO_ESCAPE) return;
    this.sentences.delete(player.state.id);
    match.revive(player);
  }

  interact(): boolean {
    return false;
  }

  submitPuzzle(): void {}

  onStairShift(): void {}

  private takeStrike(player: MatchPlayer): void {
    player.state.livesRemaining -= 1;
    if (player.state.livesRemaining <= 0) {
      this.eliminate(player);
      return;
    }
    this.match.respawn(player);
    this.announce(player, null, false);
  }

  private eliminate(player: MatchPlayer): void {
    this.sentences.delete(player.state.id);
    this.match.eliminate(player);
    this.announce(player, null, true);
  }

  private announce(player: MatchPlayer, cellId: string | null, eliminated: boolean): void {
    this.match.send({
      type: 'player_caught', playerId: player.state.id, mode: this.match.config.catchRule, cellId, eliminated,
    }, 'all');
  }

  private lockdownInterval(): number {
    const [min, max] = LOCKDOWN_INTERVAL_MS[this.match.config.survivalFogSpeed];
    return this.match.rng.range(min, max);
  }

  private advanceLockdown(): void {
    const { match } = this;
    if (this.nextLockdownAtMs === null) return;
    const next = LOCKDOWN_ORDER.find((storey) => !match.lockedStoreys.includes(storey));
    if (next === undefined) {
      this.nextLockdownAtMs = null;
    } else if (match.nowMs >= this.nextLockdownAtMs) {
      match.lockedStoreys.push(next);
      match.warningStorey = null;
      const isLast = match.lockedStoreys.length === LOCKDOWN_ORDER.length;
      const interval = this.suddenDeath ? SUDDEN_DEATH_LOCKDOWN_MS : this.lockdownInterval();
      this.nextLockdownAtMs = isLast ? null : match.nowMs + interval;
    } else if (match.nowMs >= this.nextLockdownAtMs - LOCKDOWN_WARNING_MS) {
      match.warningStorey = next;
    }
  }

  private applyFog(): void {
    const { match } = this;
    if (match.nowMs < this.fogTickAtMs) return;
    this.fogTickAtMs = match.nowMs + FOG_TICK_MS;
    for (const player of match.playing()) {
      if (!match.lockedStoreys.includes(player.state.storey)) continue;
      const { id } = player.state;
      if (match.nowMs >= (this.nextCoughAtMs.get(id) ?? 0)) {
        this.nextCoughAtMs.set(id, match.nowMs + FOG_COUGH_MS);
        match.noise.emit({ kind: 'cough', at: player.state, sourceId: id });
      }
      player.health -= FOG_DAMAGE_PER_SECOND * (FOG_TICK_MS / 1000);
      if (player.health > 0) continue;
      match.dropHeldItem(player);
      if (match.config.catchRule === 'two_strikes') this.takeStrike(player);
      else this.eliminate(player);
    }
  }

  private checkSentences(): void {
    for (const [id, sentence] of this.sentences) {
      const player = this.match.players.get(id);
      if (!player || !isPlaying(player)) this.sentences.delete(id);
      else if (this.match.nowMs >= sentence.sealedAtMs + CELL_WINDOW_MS) this.eliminate(player);
    }
  }

  private checkSuddenDeath(): void {
    const { match } = this;
    if (this.suddenDeath) return;
    const alive = match.playing().length;
    // Small lobbies start at or below the limit, so there somebody has to fall first.
    const fewRemain = alive <= SUDDEN_DEATH_PLAYERS && alive < match.starterCount;
    if (!fewRemain && match.nowMs < this.matchEndsAtMs - SUDDEN_DEATH_MS) return;
    this.suddenDeath = true;
    // The stairs stay as they are, which connects every open storey to the final one (INV-09).
    this.stairs.freeze();
    if (this.nextLockdownAtMs !== null) {
      this.nextLockdownAtMs = Math.min(this.nextLockdownAtMs, match.nowMs + SUDDEN_DEATH_LOCKDOWN_MS);
    }
  }

  private checkWinner(): void {
    const { match } = this;
    const alive = match.playing();
    const idsOf = (players: readonly MatchPlayer[]): string[] => players.map(({ state }) => state.id);
    if (alive.length === 0) {
      // Everybody left fell in the same tick: a draw. A solo player simply lost.
      const winnerIds = match.starterCount > 1 ? match.eliminatedThisTick : [];
      match.outcome = { winnerIds: [...winnerIds], reason: winnerIds.length > 0 ? 'draw' : 'no_survivors' };
    } else if (alive.length === 1 && match.starterCount > 1) {
      match.outcome = { winnerIds: idsOf(alive), reason: 'last_survivor' };
    } else if (match.nowMs >= this.matchEndsAtMs) {
      // Time is up: free players beat sealed ones, then lives decide. Ties share the win.
      const score = ({ state }: MatchPlayer): number => (state.capturedCellId === null ? 10 : 0) + state.livesRemaining;
      const best = Math.max(...alive.map(score));
      match.outcome = { winnerIds: idsOf(alive.filter((player) => score(player) === best)), reason: 'time_expired' };
    }
  }
}
