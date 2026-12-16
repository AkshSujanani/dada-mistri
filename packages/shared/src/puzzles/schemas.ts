/**
 * Puzzle payloads that may cross the network. Prompts carry only what a player is meant to see:
 * never add a solution or a generator seed to these types (INV-08).
 */
export const PUZZLE_TYPES = ['symbol_cipher', 'brick_balance', 'gear_tumbler', 'pipe_valve'] as const;
export type PuzzleType = (typeof PUZZLE_TYPES)[number];

export const MASON_SYMBOLS = ['trowel', 'hammer', 'compass', 'square', 'plumb', 'arch', 'keystone', 'brick'] as const;
export type MasonSymbol = (typeof MASON_SYMBOLS)[number];

/** Decode `inscription` by replacing each symbol using `legend`. */
export interface SymbolCipherPrompt {
  type: 'symbol_cipher';
  inscription: MasonSymbol[];
  legend: Array<{ from: MasonSymbol; to: MasonSymbol }>;
}

/** Put every loose brick on a pan so that both pans weigh the same. */
export interface BrickBalancePrompt {
  type: 'brick_balance';
  leftFixedWeight: number;
  rightFixedWeight: number;
  looseWeights: number[];
}

/**
 * Bring every dial to position 0. Turning dial `i` one step advances it and every dial in
 * `couplings[i]` by one position, wrapping at `positionsPerDial`.
 */
export interface GearTumblerPrompt {
  type: 'gear_tumbler';
  positionsPerDial: number;
  startPositions: number[];
  couplings: number[][];
}

/** Open valves so that the sum of `pressurePerTurn[i] * turns[i]` equals `targetPressure`. */
export interface PipeValvePrompt {
  type: 'pipe_valve';
  pressurePerTurn: number[];
  maxTurns: number;
  targetPressure: number;
}

export type PuzzlePromptData = SymbolCipherPrompt | BrickBalancePrompt | GearTumblerPrompt | PipeValvePrompt;

export type PuzzleAttempt =
  | { type: 'symbol_cipher'; sequence: MasonSymbol[] }
  /** One entry per loose brick, in prompt order. */
  | { type: 'brick_balance'; pans: Array<'left' | 'right'> }
  /** Steps turned per dial. */
  | { type: 'gear_tumbler'; turns: number[] }
  /** Turns opened per valve. */
  | { type: 'pipe_valve'; turns: number[] };

/** Longest list accepted in an attempt, so a hostile client cannot submit huge payloads. */
export const MAX_ATTEMPT_LENGTH = 16;
const MAX_TURNS = 1000;

function isListOf(value: unknown, isEntry: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_ATTEMPT_LENGTH && value.every(isEntry);
}

const isTurnCount = (entry: unknown): boolean =>
  typeof entry === 'number' && Number.isInteger(entry) && entry >= 0 && entry <= MAX_TURNS;

/** Checks the shape of an untrusted `puzzle_submit` payload. It does not check the answer. */
export function isPuzzleAttempt(payload: unknown): payload is PuzzleAttempt {
  if (typeof payload !== 'object' || payload === null) return false;
  const attempt = payload as Record<string, unknown>;
  switch (attempt.type) {
    case 'symbol_cipher':
      return isListOf(attempt.sequence, (entry) => (MASON_SYMBOLS as readonly unknown[]).includes(entry));
    case 'brick_balance':
      return isListOf(attempt.pans, (entry) => entry === 'left' || entry === 'right');
    case 'gear_tumbler':
    case 'pipe_valve':
      return isListOf(attempt.turns, isTurnCount);
    default:
      return false;
  }
}
