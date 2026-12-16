import {
  MASON_SYMBOLS, PUZZLE_TYPES,
  type DoorId, type MasonSymbol, type PuzzleAttempt, type PuzzlePromptData, type PuzzleType,
} from '@dada-mistri/shared';
import { Rng } from '../util/rng.js';

export const PUZZLE_IDLE_MS = 60_000;

/**
 * Each generator starts from a hidden solution, so every puzzle can be solved, and returns only the
 * prompt. The solution and the seed are thrown away (INV-08): attempts are checked by the prompt's
 * own rules, which also accepts any other correct answer.
 */
const GENERATORS: { [T in PuzzleType]: (rng: Rng) => Extract<PuzzlePromptData, { type: T }> } = {
  symbol_cipher(rng) {
    const targets = rng.shuffle(MASON_SYMBOLS);
    return {
      type: 'symbol_cipher',
      inscription: Array.from({ length: rng.int(4, 6) }, () => rng.pick(MASON_SYMBOLS)),
      legend: rng.shuffle(MASON_SYMBOLS.map((from, index) => ({ from, to: targets[index]! }))),
    };
  },
  brick_balance(rng) {
    const looseWeights = Array.from({ length: rng.int(4, 6) }, () => rng.int(1, 12));
    const difference = looseWeights.reduce((sum, weight) => sum + (rng.next() < 0.5 ? weight : -weight), 0);
    const base = rng.int(1, 9);
    return {
      type: 'brick_balance',
      leftFixedWeight: base + Math.max(-difference, 0),
      rightFixedWeight: base + Math.max(difference, 0),
      looseWeights,
    };
  },
  gear_tumbler(rng) {
    const dials = rng.int(3, 4);
    const positionsPerDial = rng.int(5, 8);
    const couplings = Array.from({ length: dials }, (_, dial) =>
      Array.from({ length: dials }, (_unused, other) => other).filter((other) => other !== dial && rng.next() < 0.35));
    const solution = Array.from({ length: dials }, () => rng.int(0, positionsPerDial - 1));
    // Make sure at least one dial has to move.
    if (!solution.some((turns) => turns > 0)) solution[0] = 1;
    const advanced = turnDials(new Array<number>(dials).fill(0), couplings, solution);
    const startPositions = advanced.map((position) => (positionsPerDial - position % positionsPerDial) % positionsPerDial);
    return { type: 'gear_tumbler', positionsPerDial, startPositions, couplings };
  },
  pipe_valve(rng) {
    const pressurePerTurn = rng.shuffle([2, 3, 4, 5, 7, 9, 11]).slice(0, rng.int(3, 4));
    const maxTurns = rng.int(4, 6);
    const solution = pressurePerTurn.map(() => rng.int(0, maxTurns));
    if (!solution.some((turns) => turns > 0)) solution[0] = 1;
    return {
      type: 'pipe_valve', pressurePerTurn, maxTurns,
      targetPressure: pressurePerTurn.reduce((sum, pressure, index) => sum + pressure * solution[index]!, 0),
    };
  },
};

function turnDials(positions: readonly number[], couplings: readonly number[][], turns: readonly number[]): number[] {
  const result = [...positions];
  turns.forEach((count, dial) => {
    for (const moved of [dial, ...couplings[dial]!]) result[moved] = result[moved]! + count;
  });
  return result;
}

export function generatePuzzle(seed: number, type?: PuzzleType): PuzzlePromptData {
  const rng = new Rng(seed);
  const isAlreadySolved = (prompt: PuzzlePromptData): boolean =>
    prompt.type === 'gear_tumbler' && prompt.startPositions.every((position) => position === 0);
  for (;;) {
    const prompt = GENERATORS[type ?? rng.pick(PUZZLE_TYPES)](rng);
    if (!isAlreadySolved(prompt)) return prompt;
  }
}

/** Checks an attempt against the rules printed in `packages/shared/src/puzzles/schemas.ts`. */
export function isCorrectAttempt(prompt: PuzzlePromptData, attempt: PuzzleAttempt): boolean {
  switch (prompt.type) {
    case 'symbol_cipher': {
      if (attempt.type !== prompt.type || attempt.sequence.length !== prompt.inscription.length) return false;
      const legend = new Map<MasonSymbol, MasonSymbol>(prompt.legend.map(({ from, to }) => [from, to]));
      return prompt.inscription.every((symbol, index) => legend.get(symbol) === attempt.sequence[index]);
    }
    case 'brick_balance': {
      if (attempt.type !== prompt.type || attempt.pans.length !== prompt.looseWeights.length) return false;
      const weigh = (pan: 'left' | 'right'): number =>
        prompt.looseWeights.reduce((sum, weight, index) => (attempt.pans[index] === pan ? sum + weight : sum), 0);
      return prompt.leftFixedWeight + weigh('left') === prompt.rightFixedWeight + weigh('right');
    }
    case 'gear_tumbler':
      if (attempt.type !== prompt.type || attempt.turns.length !== prompt.startPositions.length) return false;
      return turnDials(prompt.startPositions, prompt.couplings, attempt.turns)
        .every((position) => position % prompt.positionsPerDial === 0);
    case 'pipe_valve':
      return attempt.type === prompt.type && attempt.turns.length === prompt.pressurePerTurn.length
        && attempt.turns.every((turns) => turns <= prompt.maxTurns)
        && prompt.pressurePerTurn.reduce((sum, pressure, index) => sum + pressure * attempt.turns[index]!, 0) === prompt.targetPressure;
  }
}

export interface Puzzle {
  version: number;
  prompt: PuzzlePromptData;
  solved: boolean;
}

/** The two door puzzles of an Escape match, which keep changing until they are solved. */
export class PuzzleEngine {
  private readonly puzzles: Record<DoorId, Puzzle & { lastActivityMs: number }>;

  constructor(private readonly rng: Rng, nowMs: number) {
    const create = (): Puzzle & { lastActivityMs: number } =>
      ({ version: 1, prompt: this.freshPrompt(null), solved: false, lastActivityMs: nowMs });
    this.puzzles = { door_1: create(), door_2: create() };
  }

  get(doorId: DoorId): Readonly<Puzzle> {
    return this.puzzles[doorId];
  }

  /** Somebody is looking at the puzzle, so the idle timer starts over. */
  touch(doorId: DoorId, nowMs: number): void {
    this.puzzles[doorId].lastActivityMs = nowMs;
  }

  /** A wrong answer scrambles the puzzle. The caller sounds the alarm. */
  submit(doorId: DoorId, attempt: PuzzleAttempt, nowMs: number): boolean {
    const puzzle = this.puzzles[doorId];
    if (puzzle.solved) return true;
    puzzle.solved = isCorrectAttempt(puzzle.prompt, attempt);
    if (!puzzle.solved) this.mutate(doorId, nowMs);
    return puzzle.solved;
  }

  /** Returns false once the puzzle is solved, because then it stays as it is. */
  mutate(doorId: DoorId, nowMs: number): boolean {
    const puzzle = this.puzzles[doorId];
    if (puzzle.solved) return false;
    puzzle.prompt = this.freshPrompt(puzzle.prompt);
    puzzle.version += 1;
    puzzle.lastActivityMs = nowMs;
    return true;
  }

  /** Mutates and returns every unfinished puzzle that nobody touched for a minute. */
  mutateIdle(nowMs: number): DoorId[] {
    return (['door_1', 'door_2'] as const).filter((doorId) =>
      nowMs - this.puzzles[doorId].lastActivityMs >= PUZZLE_IDLE_MS && this.mutate(doorId, nowMs));
  }

  private freshPrompt(previous: PuzzlePromptData | null): PuzzlePromptData {
    for (;;) {
      const prompt = generatePuzzle(this.rng.int(0, 0xffffffff));
      if (JSON.stringify(prompt) !== JSON.stringify(previous)) return prompt;
    }
  }
}
