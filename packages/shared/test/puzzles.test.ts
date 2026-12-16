import { describe, expect, it } from 'vitest';
import { MAX_ATTEMPT_LENGTH, isPuzzleAttempt } from '../src/index.js';

describe('isPuzzleAttempt', () => {
  it.each([
    { type: 'symbol_cipher', sequence: ['trowel', 'arch'] },
    { type: 'brick_balance', pans: ['left', 'right'] },
    { type: 'gear_tumbler', turns: [0, 3] },
    { type: 'pipe_valve', turns: [1] },
  ])('accepts a well-formed $type attempt', (payload) => {
    expect(isPuzzleAttempt(payload)).toBe(true);
  });

  it.each([
    null, 'symbol_cipher', [], {}, { type: 'unknown' },
    { type: 'symbol_cipher', sequence: ['banana'] },
    { type: 'brick_balance', pans: [] },
    { type: 'gear_tumbler', turns: [1.5] },
    { type: 'pipe_valve', turns: [-1] },
    { type: 'pipe_valve', turns: Array(MAX_ATTEMPT_LENGTH + 1).fill(0) },
  ])('rejects untrusted payload %j', (payload) => {
    expect(isPuzzleAttempt(payload)).toBe(false);
  });
});
