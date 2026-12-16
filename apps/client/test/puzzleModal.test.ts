import {
  isPuzzleAttempt,
  type BrickBalancePrompt, type GearTumblerPrompt, type PipeValvePrompt, type SymbolCipherPrompt,
} from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import {
  addSymbol, buildPuzzleAttempt, clearSymbol, createPuzzleState, dialPositions, panWeights, placeBrick, totalPressure,
  turnDial, turnValve, type PuzzleState,
} from '../src/ui/PuzzleModalUI.js';

const start = <T extends PuzzleState['type']>(prompt: Extract<PuzzleState, { type: T }>['prompt']) =>
  createPuzzleState(prompt) as Extract<PuzzleState, { type: T }>;

describe('puzzle state and attempts', () => {
  it('symbol_cipher: fills the places in order and can take one back', () => {
    const prompt: SymbolCipherPrompt = { type: 'symbol_cipher', inscription: ['arch', 'brick', 'arch'], legend: [{ from: 'arch', to: 'plumb' }, { from: 'brick', to: 'trowel' }] };
    let state = start<'symbol_cipher'>(prompt);
    expect(buildPuzzleAttempt(state)).toBeNull();
    for (const symbol of ['plumb', 'hammer', 'plumb'] as const) state = addSymbol(state, symbol);
    state = clearSymbol(state, 1);
    expect(buildPuzzleAttempt(state)).toBeNull();
    state = addSymbol(state, 'trowel');
    expect(addSymbol(state, 'arch')).toBe(state);
    expect(buildPuzzleAttempt(state)).toEqual({ type: 'symbol_cipher', sequence: ['plumb', 'trowel', 'plumb'] });
  });

  it('brick_balance: needs every brick on a pan and weighs both sides', () => {
    const prompt: BrickBalancePrompt = { type: 'brick_balance', leftFixedWeight: 3, rightFixedWeight: 5, looseWeights: [4, 1, 3] };
    let state = start<'brick_balance'>(prompt);
    expect(panWeights(state)).toEqual({ left: 3, right: 5 });
    state = placeBrick(placeBrick(state, 0, 'left'), 1, 'left');
    expect(buildPuzzleAttempt(state)).toBeNull();
    state = placeBrick(state, 2, 'right');
    expect(panWeights(state)).toEqual({ left: 8, right: 8 });
    expect(buildPuzzleAttempt(state)).toEqual({ type: 'brick_balance', pans: ['left', 'left', 'right'] });
  });

  it('gear_tumbler: drags coupled dials along and never counts below zero', () => {
    const prompt: GearTumblerPrompt = { type: 'gear_tumbler', positionsPerDial: 5, startPositions: [4, 2, 0], couplings: [[1], [], [0]] };
    let state = start<'gear_tumbler'>(prompt);
    expect(dialPositions(state)).toEqual([4, 2, 0]);
    state = turnDial(state, 0, 1);
    expect(dialPositions(state)).toEqual([0, 3, 0]);
    state = turnDial(state, 1, -3);
    expect(state.turns).toEqual([1, 2, 0]);
    expect(dialPositions(state)).toEqual([0, 0, 0]);
    expect(buildPuzzleAttempt(state)).toEqual({ type: 'gear_tumbler', turns: [1, 2, 0] });
  });

  it('pipe_valve: stays within the turns a valve has and adds up the pressure', () => {
    const prompt: PipeValvePrompt = { type: 'pipe_valve', pressurePerTurn: [3, 7], maxTurns: 4, targetPressure: 20 };
    let state = start<'pipe_valve'>(prompt);
    state = turnValve(turnValve(state, 0, -1), 1, 9);
    expect(state.turns).toEqual([0, 4]);
    state = turnValve(turnValve(state, 0, 2), 1, -2);
    expect(totalPressure(state)).toBe(prompt.targetPressure);
    expect(buildPuzzleAttempt(state)).toEqual({ type: 'pipe_valve', turns: [2, 2] });
  });

  it('builds payloads that the server accepts as well-formed', () => {
    const states: PuzzleState[] = [
      addSymbol(start<'symbol_cipher'>({ type: 'symbol_cipher', inscription: ['arch'], legend: [] }), 'keystone'),
      placeBrick(start<'brick_balance'>({ type: 'brick_balance', leftFixedWeight: 0, rightFixedWeight: 0, looseWeights: [1] }), 0, 'right'),
      start<'gear_tumbler'>({ type: 'gear_tumbler', positionsPerDial: 5, startPositions: [1, 2, 3], couplings: [[], [], []] }),
      start<'pipe_valve'>({ type: 'pipe_valve', pressurePerTurn: [1, 2], maxTurns: 3, targetPressure: 2 }),
    ];
    for (const state of states) expect(isPuzzleAttempt(buildPuzzleAttempt(state))).toBe(true);
  });
});
