import {
  MASON_SYMBOLS,
  type BrickBalancePrompt, type DoorId, type GearTumblerPrompt, type MasonSymbol, type PipeValvePrompt,
  type PuzzleAttempt, type PuzzlePromptData, type SymbolCipherPrompt,
} from '@dada-mistri/shared';
import { symbolIconUrl } from '../util/assets.js';
import { clamp } from '../util/math.js';
import { h, icon } from './dom.js';

// --- State, free of any DOM -----------------------------------------------------------------------

export type Pan = 'left' | 'right';
export type PuzzleState =
  | { type: 'symbol_cipher'; prompt: SymbolCipherPrompt; sequence: Array<MasonSymbol | null> }
  | { type: 'brick_balance'; prompt: BrickBalancePrompt; pans: Array<Pan | null> }
  | { type: 'gear_tumbler'; prompt: GearTumblerPrompt; turns: number[] }
  | { type: 'pipe_valve'; prompt: PipeValvePrompt; turns: number[] };
type StateOf<T extends PuzzleState['type']> = Extract<PuzzleState, { type: T }>;

export function createPuzzleState(prompt: PuzzlePromptData): PuzzleState {
  switch (prompt.type) {
    case 'symbol_cipher':
      return { type: prompt.type, prompt, sequence: prompt.inscription.map(() => null) };
    case 'brick_balance':
      return { type: prompt.type, prompt, pans: prompt.looseWeights.map(() => null) };
    case 'gear_tumbler':
      return { type: prompt.type, prompt, turns: prompt.startPositions.map(() => 0) };
    case 'pipe_valve':
      return { type: prompt.type, prompt, turns: prompt.pressurePerTurn.map(() => 0) };
  }
}

const replaceAt = <T>(list: readonly T[], index: number, value: T): T[] =>
  list.map((entry, position) => (position === index ? value : entry));

/** Writes the symbol into the first empty place. */
export function addSymbol(state: StateOf<'symbol_cipher'>, symbol: MasonSymbol): StateOf<'symbol_cipher'> {
  const index = state.sequence.indexOf(null);
  return index < 0 ? state : { ...state, sequence: replaceAt(state.sequence, index, symbol) };
}

export function clearSymbol(state: StateOf<'symbol_cipher'>, index: number): StateOf<'symbol_cipher'> {
  return { ...state, sequence: replaceAt(state.sequence, index, null) };
}

export function placeBrick(state: StateOf<'brick_balance'>, index: number, pan: Pan): StateOf<'brick_balance'> {
  return { ...state, pans: replaceAt(state.pans, index, pan) };
}

/** A full turn brings a dial back, so the count wraps and never becomes negative. */
export function turnDial(state: StateOf<'gear_tumbler'>, index: number, steps: number): StateOf<'gear_tumbler'> {
  const { positionsPerDial } = state.prompt;
  const turns = (((state.turns[index]! + steps) % positionsPerDial) + positionsPerDial) % positionsPerDial;
  return { ...state, turns: replaceAt(state.turns, index, turns) };
}

export function turnValve(state: StateOf<'pipe_valve'>, index: number, steps: number): StateOf<'pipe_valve'> {
  return { ...state, turns: replaceAt(state.turns, index, clamp(state.turns[index]! + steps, 0, state.prompt.maxTurns)) };
}

export function panWeights({ prompt, pans }: StateOf<'brick_balance'>): Record<Pan, number> {
  const weigh = (pan: Pan): number => prompt.looseWeights.reduce((sum, weight, index) => (pans[index] === pan ? sum + weight : sum), 0);
  return { left: prompt.leftFixedWeight + weigh('left'), right: prompt.rightFixedWeight + weigh('right') };
}

/** Where every dial points now, with each turn also moving the coupled dials. */
export function dialPositions({ prompt, turns }: StateOf<'gear_tumbler'>): number[] {
  const positions = [...prompt.startPositions];
  turns.forEach((count, dial) => {
    for (const moved of [dial, ...(prompt.couplings[dial] ?? [])]) positions[moved] = (positions[moved]! + count) % prompt.positionsPerDial;
  });
  return positions;
}

export function totalPressure({ prompt, turns }: StateOf<'pipe_valve'>): number {
  return prompt.pressurePerTurn.reduce((sum, pressure, index) => sum + pressure * turns[index]!, 0);
}

/** The `puzzle_submit` payload, or null while something is still missing. */
export function buildPuzzleAttempt(state: PuzzleState): PuzzleAttempt | null {
  switch (state.type) {
    case 'symbol_cipher': {
      const sequence = state.sequence.filter((symbol): symbol is MasonSymbol => symbol !== null);
      return sequence.length === state.sequence.length ? { type: state.type, sequence } : null;
    }
    case 'brick_balance': {
      const pans = state.pans.filter((pan): pan is Pan => pan !== null);
      return pans.length === state.pans.length ? { type: state.type, pans } : null;
    }
    case 'gear_tumbler':
    case 'pipe_valve':
      return { type: state.type, turns: [...state.turns] };
  }
}

// --- Dialog ---------------------------------------------------------------------------------------------

const TITLES: Readonly<Record<PuzzleState['type'], { title: string; hint: string }>> = {
  symbol_cipher: { title: 'The mason’s cipher', hint: 'Replace every symbol of the inscription using the legend.' },
  brick_balance: { title: 'The counterweight', hint: 'Put every loose brick on a pan so that both sides weigh the same.' },
  gear_tumbler: { title: 'The tumbler gears', hint: 'Bring every dial to 0. Some dials drag others along.' },
  pipe_valve: { title: 'The pressure valves', hint: 'Open the valves until the gauge shows exactly the target.' },
};

export interface PuzzleHooks {
  onSubmit(doorId: DoorId, attempt: PuzzleAttempt): void;
  onClose(): void;
}

/** The lock beside a faucet door. A wrong answer sounds the alarm and scrambles it. */
export class PuzzleModalUI {
  private readonly dialog: HTMLElement;
  private doorId: DoorId | null = null;
  private version = 0;
  private state: PuzzleState | null = null;
  private notice = '';
  private isWaiting = false;

  constructor(parent: HTMLElement, private readonly hooks: PuzzleHooks) {
    this.dialog = h('section', { class: 'puzzle', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Lock puzzle', hidden: true });
    parent.append(this.dialog);
    window.addEventListener('keydown', ({ code }) => {
      if (code === 'Escape' && this.isOpen) this.close();
    });
  }

  get isOpen(): boolean {
    return this.state !== null;
  }

  get openDoor(): DoorId | null {
    return this.doorId;
  }

  /** Opens the puzzle, or replaces it when the lock has changed. Keeps the work done otherwise. */
  show(doorId: DoorId, version: number, prompt: PuzzlePromptData): void {
    if (this.state && this.doorId === doorId && this.version === version) return;
    if (this.state && this.doorId === doorId && !this.notice) this.notice = 'The lock has shifted.';
    if (this.doorId !== doorId) this.notice = '';
    this.doorId = doorId;
    this.version = version;
    this.state = createPuzzleState(prompt);
    this.isWaiting = false;
    this.render();
  }

  showResult(doorId: DoorId, accepted: boolean): void {
    if (doorId !== this.doorId) return;
    if (accepted) {
      this.close();
      return;
    }
    this.notice = 'Wrong! The alarm rings through the castle and the lock rearranges itself.';
    this.dialog.classList.remove('alarm');
    void this.dialog.offsetWidth; // Restarts the animation.
    this.dialog.classList.add('alarm');
  }

  close(): void {
    if (!this.state) return;
    this.state = null;
    this.doorId = null;
    this.notice = '';
    this.dialog.hidden = true;
    this.hooks.onClose();
  }

  private change(state: PuzzleState): void {
    this.state = state;
    this.notice = '';
    this.render();
  }

  private submit(): void {
    const attempt = this.state && buildPuzzleAttempt(this.state);
    if (!attempt || !this.doorId || this.isWaiting) return;
    this.isWaiting = true;
    this.render();
    this.hooks.onSubmit(this.doorId, attempt);
    // The server ignores attempts from out of reach, so do not wait for an answer for ever.
    const { version } = this;
    setTimeout(() => {
      if (!this.state || this.version !== version || !this.isWaiting) return;
      this.isWaiting = false;
      this.render();
    }, 2000);
  }

  private render(): void {
    const { state } = this;
    if (!state) return;
    const { title, hint } = TITLES[state.type];
    const touch = window.matchMedia?.('(any-pointer: coarse)').matches;
    const focused = document.activeElement?.getAttribute('data-key');
    this.dialog.hidden = false;
    this.dialog.replaceChildren(
      h('header', {}, h('h2', {}, title), h('button', { class: 'quiet', 'data-key': 'close', onclick: () => this.close() }, touch ? 'Step back' : 'Step back (Esc)')),
      h('p', { class: 'hint' }, hint),
      this.body(state),
      h('p', { class: 'notice', role: 'status' }, this.notice),
      h('button', {
        class: 'primary', 'data-key': 'submit', disabled: buildPuzzleAttempt(state) === null || this.isWaiting, onclick: () => this.submit(),
      }, this.isWaiting ? 'The lock turns…' : 'Try the lock'),
    );
    if (touch) return;
    // Rendering replaces the buttons, so keyboard users would lose their place.
    const target = focused ? this.dialog.querySelector<HTMLElement>(`[data-key="${focused}"]`) : null;
    (target ?? this.dialog.querySelector<HTMLElement>('[data-key]:not([data-key="close"])'))?.focus();
  }

  private body(state: PuzzleState): HTMLElement {
    switch (state.type) {
      case 'symbol_cipher': return this.cipher(state);
      case 'brick_balance': return this.balance(state);
      case 'gear_tumbler': return this.tumbler(state);
      case 'pipe_valve': return this.valves(state);
    }
  }

  private cipher(state: StateOf<'symbol_cipher'>): HTMLElement {
    const { inscription, legend } = state.prompt;
    const symbol = (name: MasonSymbol): HTMLElement => icon(symbolIconUrl(name), name, 'symbol');
    return h('div', { class: 'cipher' },
      h('div', { class: 'legend', 'aria-label': 'Legend' },
        ...legend.map(({ from, to }) => h('span', {}, symbol(from), '→', symbol(to)))),
      h('div', { class: 'row inscription', 'aria-label': 'Inscription' }, ...inscription.map(symbol)),
      h('div', { class: 'row answer', 'aria-label': 'Your answer' }, ...state.sequence.map((entry, index) =>
        h('button', {
          'data-key': `slot${index}`, 'aria-label': entry ? `Remove ${entry}` : `Empty place ${index + 1}`,
          onclick: () => this.change(clearSymbol(state, index)),
        }, entry ? symbol(entry) : '·'))),
      h('div', { class: 'row palette', 'aria-label': 'Symbols' }, ...MASON_SYMBOLS.map((name) =>
        h('button', { 'data-key': name, title: name, onclick: () => this.change(addSymbol(state, name)) }, symbol(name)))));
  }

  private balance(state: StateOf<'brick_balance'>): HTMLElement {
    const weights = panWeights(state);
    const tilt = clamp((weights.right - weights.left) * 0.8, -7, 7);
    const pan = (side: Pan, label: string, fixed: number): HTMLElement => h('div', { class: 'pan' },
      h('strong', {}, `${label}: ${weights[side]}`), h('small', {}, `${fixed} fixed`));
    return h('div', { class: 'balance' },
      h('div', { class: 'beam', style: `transform: rotate(${tilt}deg)` }),
      h('div', { class: 'row pans' }, pan('left', 'Left', state.prompt.leftFixedWeight), pan('right', 'Right', state.prompt.rightFixedWeight)),
      h('div', { class: 'bricks' }, ...state.prompt.looseWeights.map((weight, index) => {
        const side = (pan: Pan, label: string): HTMLElement => h('button', {
          'data-key': `${pan}${index}`, 'aria-pressed': String(state.pans[index] === pan), 'aria-label': `Brick ${weight} on the ${pan} pan`,
          onclick: () => this.change(placeBrick(state, index, pan)),
        }, label);
        return h('div', { class: 'brick' }, side('left', '◀'), h('span', {}, String(weight)), side('right', '▶'));
      })));
  }

  private tumbler(state: StateOf<'gear_tumbler'>): HTMLElement {
    const positions = dialPositions(state);
    const { positionsPerDial, couplings } = state.prompt;
    return h('div', { class: 'row dials' }, ...positions.map((position, index) => {
      const coupled = couplings[index] ?? [];
      return h('div', { class: position === 0 ? 'dial home' : 'dial' },
        h('div', { class: 'face' },
          h('i', { style: `transform: rotate(${(position / positionsPerDial) * 360}deg)` }), h('strong', {}, String(position))),
        h('div', { class: 'row' },
          h('button', { 'data-key': `back${index}`, 'aria-label': `Turn dial ${index + 1} back`, onclick: () => this.change(turnDial(state, index, -1)) }, '−'),
          h('button', { 'data-key': `on${index}`, 'aria-label': `Turn dial ${index + 1} forward`, onclick: () => this.change(turnDial(state, index, 1)) }, '+')),
        h('small', {}, `Dial ${index + 1}`, coupled.length > 0 ? ` drags ${coupled.map((other) => other + 1).join(', ')}` : ''));
    }));
  }

  private valves(state: StateOf<'pipe_valve'>): HTMLElement {
    const { targetPressure, pressurePerTurn, maxTurns } = state.prompt;
    const pressure = totalPressure(state);
    const highest = Math.max(pressurePerTurn.reduce((sum, value) => sum + value * maxTurns, 0), 1);
    return h('div', { class: 'valves' },
      h('div', { class: 'gauge' },
        h('div', { class: 'fill', style: `width: ${(pressure / highest) * 100}%` }),
        h('div', { class: 'target', style: `left: ${(targetPressure / highest) * 100}%` })),
      h('p', {}, h('strong', {}, String(pressure)), ` of ${targetPressure}`),
      h('div', { class: 'row' }, ...pressurePerTurn.map((value, index) => h('div', { class: 'valve' },
        h('strong', {}, `${state.turns[index]} / ${maxTurns}`), h('small', {}, `+${value} per turn`),
        h('div', { class: 'row' },
          h('button', { 'data-key': `shut${index}`, 'aria-label': `Close valve ${index + 1}`, disabled: state.turns[index] === 0, onclick: () => this.change(turnValve(state, index, -1)) }, '−'),
          h('button', { 'data-key': `open${index}`, 'aria-label': `Open valve ${index + 1}`, disabled: state.turns[index] === maxTurns, onclick: () => this.change(turnValve(state, index, 1)) }, '+'))))));
  }
}
