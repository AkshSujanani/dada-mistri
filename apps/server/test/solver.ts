import { MASON_SYMBOLS, type PuzzleAttempt, type PuzzlePromptData } from '@dada-mistri/shared';

/** Every list of `length` whole numbers from 0 to `max`. */
function* combinations(length: number, max: number): Generator<number[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of combinations(length - 1, max)) {
    for (let value = 0; value <= max; value += 1) yield [...rest, value];
  }
}

/** Solves a puzzle from its prompt alone, like a player would. Does not use any server code. */
export function solve(prompt: PuzzlePromptData): PuzzleAttempt | null {
  switch (prompt.type) {
    case 'symbol_cipher':
      return {
        type: prompt.type,
        sequence: prompt.inscription.map((symbol) => prompt.legend.find(({ from }) => from === symbol)!.to),
      };
    case 'brick_balance':
      for (const sides of combinations(prompt.looseWeights.length, 1)) {
        const tilt = prompt.looseWeights.reduce((sum, weight, index) => sum + (sides[index] ? weight : -weight), 0);
        if (prompt.rightFixedWeight + tilt === prompt.leftFixedWeight) {
          return { type: prompt.type, pans: sides.map((side) => (side ? 'right' : 'left')) };
        }
      }
      return null;
    case 'gear_tumbler':
      for (const turns of combinations(prompt.startPositions.length, prompt.positionsPerDial - 1)) {
        const isOpen = prompt.startPositions.every((start, dial) => {
          const moved = turns.reduce((sum, count, other) =>
            (other === dial || prompt.couplings[other]!.includes(dial) ? sum + count : sum), start);
          return moved % prompt.positionsPerDial === 0;
        });
        if (isOpen) return { type: prompt.type, turns };
      }
      return null;
    case 'pipe_valve':
      for (const turns of combinations(prompt.pressurePerTurn.length, prompt.maxTurns)) {
        const pressure = prompt.pressurePerTurn.reduce((sum, each, index) => sum + each * turns[index]!, 0);
        if (pressure === prompt.targetPressure) return { type: prompt.type, turns };
      }
      return null;
  }
}

/** A well-formed answer that is certainly wrong. */
export function spoil(prompt: PuzzlePromptData): PuzzleAttempt {
  const answer = solve(prompt)!;
  switch (answer.type) {
    case 'symbol_cipher': {
      const [first, ...rest] = answer.sequence;
      return { ...answer, sequence: [MASON_SYMBOLS.find((symbol) => symbol !== first)!, ...rest] };
    }
    case 'brick_balance': {
      const [first, ...rest] = answer.pans;
      return { ...answer, pans: [first === 'left' ? 'right' : 'left', ...rest] };
    }
    case 'gear_tumbler':
    case 'pipe_valve': {
      const [first, ...rest] = answer.turns;
      return { ...answer, turns: [first! + 1, ...rest] };
    }
  }
}
