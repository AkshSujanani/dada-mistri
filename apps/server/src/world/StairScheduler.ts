import {
  areActiveStoreysConnected, storeyFloorY,
  type CastleStairShaft, type StairShaftState, type Storey, type StoreyPair, type Vec3,
} from '@dada-mistri/shared';
import type { Match, MatchPlayer } from '../engine/Match.js';
import { flightHeightAt, isOnFlight } from './ramps.js';

export const STAIR_WARNING_MS = 6000;
export const STAIR_SHIFT_MS = 4000;
const SHIFT_INTERVAL_MS = { escape: [45_000, 90_000], survival: [25_000, 40_000] } as const;
/** Interval scale for `stairShiftPace: 'fast'`. */
const FAST_PACE = 0.6;

type Connections = ReadonlyMap<string, StoreyPair>;
interface Move { shaftId: string; from: StoreyPair; to: StoreyPair }

/** Every shift of one or two shafts that keeps the open storeys connected during and after it (INV-09). */
export function findValidShifts(
  shafts: readonly Pick<CastleStairShaft, 'id' | 'connections'>[], current: Connections, locked: readonly Storey[],
): Move[][] {
  const moves = shafts.flatMap(({ id, connections }) => {
    const from = current.get(id);
    if (!from) return [];
    return connections
      .filter((to) => (to[0] !== from[0] || to[1] !== from[1]) && !to.some((storey) => locked.includes(storey)))
      .map((to): Move => ({ shaftId: id, from, to }));
  });
  const pairs = moves.flatMap((a, index) =>
    moves.slice(index + 1).filter((b) => b.shaftId !== a.shaftId).map((b) => [a, b]));
  return [...moves.map((move) => [move]), ...pairs].filter((shift) => isSafeShift(shift, current, locked));
}

function isSafeShift(shift: readonly Move[], current: Connections, locked: readonly Storey[]): boolean {
  const during = new Map<string, StoreyPair | null>(current);
  const after = new Map(current);
  for (const { shaftId, to } of shift) {
    during.set(shaftId, null);
    after.set(shaftId, to);
  }
  return areActiveStoreysConnected(during.values(), locked) && areActiveStoreysConnected(after.values(), locked);
}

/** Step 5 of the tick: warns about, validates and performs stair shifts. */
export class StairScheduler {
  /** The flight each shaft holds, or last held while it is moving. */
  private readonly current: Map<string, StoreyPair>;
  private shift: Move[] = [];
  private phase: 'idle' | 'warning' | 'shifting' = 'idle';
  private phaseStartedAtMs = 0;
  private shiftAtMs = 0;
  private frozen = false;
  /** Shaft each carried player is standing on. */
  private readonly riders = new Map<string, string>();

  constructor(private readonly match: Match, private readonly onShiftStarted: () => void = () => {}) {
    this.current = new Map([...match.stairConnections].filter((entry): entry is [string, StoreyPair] => entry[1] !== null));
    this.scheduleNext(match.nowMs);
  }

  get nextShiftAtMs(): number {
    return this.shiftAtMs;
  }

  /** Sudden death: finish the shift in progress, then never move again. */
  freeze(): void {
    this.frozen = true;
    if (this.phase === 'warning') this.phase = 'idle';
  }

  tick(): void {
    const { nowMs } = this.match;
    if (this.phase === 'shifting') {
      if (nowMs >= this.phaseStartedAtMs + STAIR_SHIFT_MS) this.finishShift();
    } else if (this.phase === 'warning') {
      if (nowMs >= this.shiftAtMs) this.commitShift();
    } else if (!this.frozen && nowMs >= this.shiftAtMs - STAIR_WARNING_MS) {
      this.announceShift();
    }
  }

  getStates(): StairShaftState[] {
    const length = this.phase === 'shifting' ? STAIR_SHIFT_MS : STAIR_WARNING_MS;
    const progress = Math.min(Math.max((this.match.nowMs - this.phaseStartedAtMs) / length, 0), 1);
    return this.match.castle.stairShafts.map(({ id }) => {
      const move = this.phase === 'idle' ? undefined : this.shift.find(({ shaftId }) => shaftId === id);
      return {
        id,
        phase: move ? this.phase : 'idle',
        connection: move && this.phase === 'shifting' ? null : this.current.get(id) ?? null,
        nextConnection: move?.to ?? null,
        progress: move ? progress : 0,
      };
    });
  }

  platformDelta(player: MatchPlayer): Vec3 | null {
    const shaftId = this.riders.get(player.state.id);
    if (shaftId === undefined) return null;
    const shaft = this.match.castle.stairShafts.find(({ id }) => id === shaftId);
    const move = this.shift.find((candidate) => candidate.shaftId === shaftId);
    const progress = Math.min((this.match.nowMs - this.phaseStartedAtMs) / STAIR_SHIFT_MS, 1);
    const height = (pair: 0 | 1): number => {
      const from = storeyFloorY(move!.from[pair]);
      return from + (storeyFloorY(move!.to[pair]) - from) * progress;
    };
    const target = shaft && move ? flightHeightAt(shaft, height(0), height(1), player.state) : null;
    if (target === null || player.state.capturedCellId !== null) {
      this.riders.delete(player.state.id); // Stepped or was dragged off the stairs.
      return null;
    }
    return [0, target - player.state.y, 0];
  }

  private scheduleNext(fromMs: number): void {
    const { mode, stairShiftPace } = this.match.config;
    const [min, max] = SHIFT_INTERVAL_MS[mode];
    this.shiftAtMs = fromMs + this.match.rng.range(min, max) * (stairShiftPace === 'fast' ? FAST_PACE : 1);
  }

  private announceShift(): void {
    const { match } = this;
    const options = findValidShifts(match.castle.stairShafts, this.current, match.lockedStoreys);
    if (options.length === 0) {
      this.scheduleNext(match.nowMs);
      return;
    }
    // Choose how many shafts move first. Otherwise the many possible pairs would crowd out singles.
    const size = match.rng.int(1, 2);
    const preferred = options.filter((option) => option.length === size);
    this.shift = match.rng.pick(preferred.length > 0 ? preferred : options);
    this.phase = 'warning';
    this.phaseStartedAtMs = match.nowMs;
    this.shiftAtMs = match.nowMs + STAIR_WARNING_MS;
    match.send({
      type: 'stair_warning', shaftIds: this.shift.map(({ shaftId }) => shaftId), countdownMs: STAIR_WARNING_MS,
    }, 'all');
  }

  private commitShift(): void {
    const { match } = this;
    // A storey may have been locked since the warning, so the candidate is checked again (INV-09).
    if (!isSafeShift(this.shift, this.current, match.lockedStoreys)) {
      this.phase = 'idle';
      this.scheduleNext(match.nowMs);
      return;
    }
    this.riders.clear();
    for (const { shaftId, from } of this.shift) {
      const shaft = match.castle.stairShafts.find(({ id }) => id === shaftId)!;
      for (const player of match.free()) {
        if (isOnFlight(shaft, from, player.state)) this.riders.set(player.state.id, shaftId);
      }
    }
    this.phase = 'shifting';
    this.phaseStartedAtMs = match.nowMs;
    const moving = new Map<string, StoreyPair | null>(this.current);
    for (const { shaftId } of this.shift) moving.set(shaftId, null);
    match.setStairConnections(moving);
    this.onShiftStarted();
  }

  private finishShift(): void {
    for (const { shaftId, to } of this.shift) this.current.set(shaftId, to);
    this.riders.clear();
    this.phase = 'idle';
    this.match.setStairConnections(new Map(this.current));
    this.scheduleNext(this.phaseStartedAtMs);
  }
}
