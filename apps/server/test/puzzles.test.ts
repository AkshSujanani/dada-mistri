import { describe, expect, it } from 'vitest';
import { PUZZLE_TYPES, isPuzzleAttempt, type PuzzlePromptData, type PuzzleType } from '@dada-mistri/shared';
import { PUZZLE_IDLE_MS, PuzzleEngine, generatePuzzle, isCorrectAttempt } from '../src/puzzles/PuzzleEngine.js';
import { Rng } from '../src/util/rng.js';
import { solve, spoil } from './solver.js';

const ALLOWED_FIELDS: Record<PuzzleType, string[]> = {
  symbol_cipher: ['inscription', 'legend', 'type'],
  brick_balance: ['leftFixedWeight', 'looseWeights', 'rightFixedWeight', 'type'],
  gear_tumbler: ['couplings', 'positionsPerDial', 'startPositions', 'type'],
  pipe_valve: ['maxTurns', 'pressurePerTurn', 'targetPressure', 'type'],
};

describe.each(PUZZLE_TYPES)('%s', (type) => {
  const prompts = Array.from({ length: 200 }, (_, seed) => generatePuzzle(seed, type));

  it('can always be solved, with an answer the protocol accepts', () => {
    for (const prompt of prompts) {
      const answer = solve(prompt);
      expect(answer).not.toBeNull();
      expect(isPuzzleAttempt(answer)).toBe(true);
      expect(isCorrectAttempt(prompt, answer!)).toBe(true);
    }
  });

  it('rejects wrong answers, wrong lengths and answers to other puzzles', () => {
    for (const prompt of prompts) {
      expect(isCorrectAttempt(prompt, spoil(prompt))).toBe(false);
      for (const other of PUZZLE_TYPES.filter((candidate) => candidate !== type)) {
        expect(isCorrectAttempt(prompt, solve(generatePuzzle(1, other))!)).toBe(false);
      }
    }
  });

  it('INV-08: the prompt holds nothing but the published fields', () => {
    for (const prompt of prompts) expect(Object.keys(prompt).sort()).toEqual(ALLOWED_FIELDS[type]);
  });

  it('is reproducible from its seed and varies between seeds', () => {
    expect(generatePuzzle(7, type)).toEqual(generatePuzzle(7, type));
    expect(new Set(prompts.map((prompt) => JSON.stringify(prompt))).size).toBeGreaterThan(190);
  });
});

describe('PuzzleEngine', () => {
  const doors = ['door_1', 'door_2'] as const;

  it('scrambles after a wrong answer and locks in a right one', () => {
    const engine = new PuzzleEngine(new Rng(3), 0);
    const first: PuzzlePromptData = engine.get('door_1').prompt;
    expect(engine.submit('door_1', spoil(first), 10)).toBe(false);
    expect(engine.get('door_1')).toMatchObject({ version: 2, solved: false });
    expect(engine.get('door_1').prompt).not.toEqual(first);
    expect(engine.get('door_2').version).toBe(1);
    expect(engine.submit('door_1', solve(engine.get('door_1').prompt)!, 20)).toBe(true);
    expect(engine.mutate('door_1', 30)).toBe(false);
    expect(engine.get('door_1')).toMatchObject({ version: 2, solved: true });
  });

  it('changes after 60 s without activity', () => {
    const engine = new PuzzleEngine(new Rng(3), 0);
    engine.touch('door_2', 30_000);
    expect(engine.mutateIdle(PUZZLE_IDLE_MS - 1)).toEqual([]);
    expect(engine.mutateIdle(PUZZLE_IDLE_MS)).toEqual(['door_1']);
    expect(engine.mutateIdle(90_000)).toEqual(['door_2']);
    expect(doors.map((door) => engine.get(door).version)).toEqual([2, 2]);
  });
});
