import {
  MAX_PLAYERS, type ClientToServerMessage, type ModeState, type Storey,
} from '@dada-mistri/shared';
import type { AiModifiers, CatchRules } from '../ai/DadaMistriAI.js';
import type { Match, MatchPlayer } from '../engine/Match.js';
import type { FurnitureManager } from '../world/FurnitureManager.js';

export type InteractMessage = Extract<ClientToServerMessage, { type: 'interact_world' }>;
export type PuzzleSubmitMessage = Extract<ClientToServerMessage, { type: 'puzzle_submit' }>;

/** What the simulation needs from a game mode. One instance lives for one match. */
export interface ModeController extends CatchRules {
  /** Places players and items. Called once, before the first tick. */
  start(): void;
  /** Step 6 of the tick. Sets `match.outcome` when the match is over. */
  tick(): void;
  getState(): ModeState;
  aiModifiers(): AiModifiers;
  /** Mode-specific interactions. Returns false to let the general rules handle the message. */
  interact(player: MatchPlayer, message: InteractMessage): boolean;
  submitPuzzle(player: MatchPlayer, message: PuzzleSubmitMessage): void;
  struggle(player: MatchPlayer): void;
  onStairShift(): void;
}

export interface ModeDeps {
  match: Match;
  furniture: FurnitureManager;
}

/** Spreads the players over the given storeys, each on their own spawn point. */
export function spawnPlayers(match: Match, storeys: readonly Storey[]): void {
  const points = storeys.map((storey) =>
    match.rng.shuffle(match.castle.spawns.players.filter((spawn) => spawn.storey === storey)).slice(0, MAX_PLAYERS));
  [...match.players.values()].forEach((player, index) => {
    const spawn = points[index % points.length]!.shift();
    if (spawn) match.placePlayer(player, spawn.position);
  });
}
