import { MAX_PLAYERS, MAX_SPECTATORS, type LobbySeat, type RoomConfig, type RoomPhase } from '@dada-mistri/shared';
import { iconUrl } from '../util/assets.js';
import { h, icon } from './dom.js';

export interface LobbyHooks {
  onCreate(name: string): void;
  onJoin(roomCode: string, name: string, role: 'player' | 'spectator_lobby'): void;
  onLeave(): void;
  onConfig(patch: Partial<RoomConfig>): void;
  onStart(): void;
  onToggleVoice(): void;
}

export interface LobbyView {
  roomCode: string;
  selfId: string;
  phase: RoomPhase;
  config: RoomConfig;
  seats: LobbySeat[];
  voice: { isEnabled: boolean; hasMicrophone: boolean; connected: number };
  /** Set while the castle is still loading. */
  loading: string | null;
}

interface Option<K extends keyof RoomConfig = keyof RoomConfig> { key: K; label: string; choices: ReadonlyArray<{ value: RoomConfig[K]; label: string; hint: string }> }
const option = <K extends keyof RoomConfig>(key: K, label: string, choices: Option<K>['choices']): Option => ({ key, label, choices }) as unknown as Option;

const OPTIONS: readonly Option[] = [
  option('mode', 'Game mode', [
    { value: 'escape', label: 'Escape', hint: 'Work together: open the vault, run the hose, rebuild the bridge.' },
    { value: 'survival', label: 'Survival', hint: 'Last survivor wins. Mortar fog closes in, storey by storey.' },
  ]),
  option('catchRule', 'When he catches you', [
    { value: 'two_strikes', label: 'Two lives', hint: 'The first catch costs your item, the second your life.' },
    { value: 'capture_cell', label: 'Masonry cell', hint: 'He walls you in until you are freed or break out.' },
  ]),
  option('proximityVoiceEnabled', 'Proximity voice', [
    { value: false, label: 'Off', hint: 'Quick pings only.' },
    { value: true, label: 'On', hint: 'Talk to whoever is near. He can hear you too.' },
  ]),
  option('stairShiftPace', 'Shifting stairs', [
    { value: 'normal', label: 'Normal', hint: 'Time to plan a route.' },
    { value: 'fast', label: 'Fast', hint: 'Hardly any time at all.' },
  ]),
  option('survivalFogSpeed', 'Mortar fog (Survival)', [
    { value: 'normal', label: 'Normal', hint: 'A storey every 75 to 90 seconds.' },
    { value: 'turbo', label: 'Turbo', hint: 'A storey every 45 to 60 seconds.' },
  ]),
];

const CONTROLS: ReadonlyArray<[string, string]> = [
  ['Left stick', 'Move'], ['Right swipe', 'Look around'], ['Action buttons', 'Tap to interact, drop or struggle'],
  ['W A S D', 'Move'], ['Mouse', 'Look'], ['Shift', 'Sprint (loud)'], ['C', 'Crouch (quiet)'], ['E', 'Take, use, arm bait'],
  ['Q', 'Drop'], ['Left button', 'Throw, hold for power'], ['R', 'Kick'], ['X', 'Slam a door or hatch'], ['F', 'Flashlight'],
  ['1 – 4', 'Ping: danger, Dada, help, item'], ['V', 'Voice on or mute'], ['Space', 'Force your cell lock (Survival)'],
];

const NAME_KEY = 'dada-mistri-name';
const CODE_LENGTH = 6;

/** Title screen and room lobby. Settings can only be changed by the admin, as the server enforces. */
export class AdminLobbyUI {
  private readonly root: HTMLElement;
  private readonly message: HTMLElement;
  private isBusy = false;
  private lastView = '';

  constructor(parent: HTMLElement, private readonly hooks: LobbyHooks) {
    this.root = h('main', { class: 'menu' });
    this.message = h('p', { class: 'notice', role: 'alert' });
    parent.append(this.root);
  }

  hide(): void {
    this.root.hidden = true;
    this.lastView = '';
  }

  showTitle(message = ''): void {
    this.root.classList.add('entry');
    this.isBusy = false;
    this.lastView = '';
    this.root.hidden = false;
    this.message.textContent = message;
    const name = h('input', {
      id: 'name', name: 'name', maxlength: '24', required: true, autocomplete: 'nickname', placeholder: 'Your name',
    });
    name.value = localStorage.getItem(NAME_KEY) ?? '';
    const code = h('input', {
      id: 'code', name: 'code', maxlength: String(CODE_LENGTH), autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'Room code',
    });
    code.value = /^[A-Za-z0-9]{6}$/.test(location.hash.slice(1)) ? location.hash.slice(1).toUpperCase() : '';

    const withName = (action: (name: string) => void): void => {
      const value = name.value.trim();
      if (this.isBusy) return;
      if (!value) {
        this.message.textContent = 'Please enter a name first.';
        name.focus();
        return;
      }
      localStorage.setItem(NAME_KEY, value);
      action(value);
    };
    const join = (role: 'player' | 'spectator_lobby'): void => withName((value) => {
      if (code.value.trim().length === CODE_LENGTH) {
        this.hooks.onJoin(code.value, value, role);
        return;
      }
      this.message.textContent = `A room code has ${CODE_LENGTH} characters.`;
      code.focus();
    });
    const form = h('form', {
      class: 'card', onsubmit: (event: Event) => {
        event.preventDefault();
        if (code.value.trim()) join('player');
        else withName((value) => this.hooks.onCreate(value));
      },
    },
    h('label', { for: 'name' }, 'Name'), name,
    h('button', { type: 'button', class: 'primary', onclick: () => withName((value) => this.hooks.onCreate(value)) }, 'Open a new castle'),
    h('hr'),
    h('label', { for: 'code' }, 'Join friends'), code,
    h('div', { class: 'row' },
      h('button', { type: 'button', onclick: () => join('player') }, 'Join as survivor'),
      h('button', { type: 'button', onclick: () => join('spectator_lobby') }, icon(iconUrl('cam_eye')), 'Watch')),
    this.message,
    h('button', { type: 'submit', hidden: true }));
    this.root.replaceChildren(
      h('header', { class: 'title' }, icon(iconUrl('crest'), '', 'crest'), h('h1', {}, 'Dada Mistri'),
        h('p', {}, 'He built every wall of this castle. He still walks through them.')),
      form, this.controls());
    if (!window.matchMedia?.('(any-pointer: coarse)').matches) (name.value && code.value ? code : name).focus();
  }

  showMessage(text: string): void {
    this.isBusy = false;
    this.message.textContent = text;
  }

  showBusy(text: string): void {
    this.isBusy = true;
    this.message.textContent = text;
  }

  showLobby(view: LobbyView): void {
    this.root.classList.remove('entry');
    // Redrawing under the pointer would swallow clicks, so only do it when something changed.
    const signature = JSON.stringify(view);
    if (signature === this.lastView) return;
    this.lastView = signature;
    this.root.hidden = false;
    const { seats, selfId, config, phase, voice, loading } = view;
    const isAdmin = seats.some(({ id, isAdmin: admin }) => id === selfId && admin);
    const players = seats.filter(({ role }) => role !== 'spectator_lobby');
    const spectators = seats.filter(({ role }) => role === 'spectator_lobby');
    const canStart = isAdmin && phase === 'lobby' && !loading && players.some(({ connected }) => connected);

    const focused = document.activeElement?.getAttribute('data-key');
    this.root.replaceChildren(
      h('header', { class: 'title small' }, icon(iconUrl('crest'), '', 'crest'), h('h1', {}, 'Dada Mistri')),
      h('section', { class: 'card lobby' },
        h('div', { class: 'row spread' },
          h('div', {}, h('small', {}, 'Room code'), h('strong', { class: 'code' }, view.roomCode)),
          h('div', { class: 'row' },
            h('button', { 'data-key': 'copy', onclick: (event: Event) => void this.copyLink(event.currentTarget as HTMLButtonElement) }, 'Copy invite link'),
            h('button', { 'data-key': 'leave', class: 'quiet', onclick: () => this.hooks.onLeave() }, 'Leave'))),
        h('div', { class: 'seats' },
          this.seatList('Survivors', players, MAX_PLAYERS, selfId), this.seatList('Spectators', spectators, MAX_SPECTATORS, selfId)),
        h('div', { class: 'options' }, ...OPTIONS.map((entry) => this.option(entry, config, isAdmin && phase === 'lobby'))),
        h('div', { class: 'row spread footer' },
          h('button', { 'data-key': 'voice', 'aria-pressed': String(voice.isEnabled), onclick: () => this.hooks.onToggleVoice() },
            icon(iconUrl(voice.isEnabled ? 'voice_on' : 'voice_off')),
            !voice.isEnabled ? 'Join voice' : `${voice.hasMicrophone ? 'Voice on' : 'Listening only'} (${voice.connected} connected)`),
          isAdmin
            ? h('button', { 'data-key': 'start', class: 'primary', disabled: !canStart, onclick: () => this.hooks.onStart() }, loading ?? 'Enter the castle')
            : h('p', { class: 'hint' }, loading ?? (phase === 'ended' ? 'The round is over.' : 'Waiting for the admin to start.'))),
        this.message),
      this.controls());
    if (focused) this.root.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
  }

  private seatList(title: string, seats: readonly LobbySeat[], capacity: number, selfId: string): HTMLElement {
    const empty = Array.from({ length: Math.max(capacity - seats.length, 0) }, () => h('li', { class: 'empty' }, 'Free'));
    return h('div', {}, h('h2', {}, `${title} ${seats.length}/${capacity}`), h('ul', {},
      ...seats.map(({ id, name, isAdmin, connected }) => h('li', { class: connected ? '' : 'gone' },
        name, id === selfId && h('small', {}, 'you'), isAdmin && h('small', { class: 'admin' }, 'admin'))), ...empty));
  }

  private option({ key, label, choices }: Option, config: RoomConfig, isEditable: boolean): HTMLElement {
    const current = choices.find(({ value }) => value === config[key]);
    return h('fieldset', { disabled: !isEditable }, h('legend', {}, label),
      h('div', { class: 'row segmented' }, ...choices.map(({ value, label: text }) => h('button', {
        type: 'button', 'data-key': `${key}:${value}`, 'aria-pressed': String(value === config[key]),
        onclick: () => this.hooks.onConfig({ [key]: value }),
      }, text))),
      h('small', {}, current?.hint ?? ''));
  }

  private controls(): HTMLElement {
    return h('details', { class: 'card controls' }, h('summary', {}, 'Controls'),
      h('dl', {}, ...CONTROLS.flatMap(([key, action]) => [h('dt', {}, key), h('dd', {}, action)])));
  }

  private async copyLink(button: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(location.href);
      button.textContent = 'Copied';
    } catch {
      button.textContent = location.href; // Clipboard access needs HTTPS or localhost.
    }
  }
}
