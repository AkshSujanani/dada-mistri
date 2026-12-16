import {
  STOREYS,
  type ClientToServerMessage, type DadaMistriState, type FilteredEscapeModeState, type FilteredRoomState, type ItemRef,
  type LobbySeat, type PlayerState, type Storey, type SurvivalModeState,
} from '@dada-mistri/shared';
import type { NoiseMeterController } from '../audio/NoiseMeterController.js';
import { storeyOccupancy } from '../player/SpectatorController.js';
import { ITEM_ART, iconUrl } from '../util/assets.js';
import type { Point3 } from '../util/math.js';
import { formatClock, h, icon, setShown, setText } from './dom.js';

export type PingKind = Extract<ClientToServerMessage, { type: 'quick_ping' }>['kind'];
export const PING_ART: Readonly<Record<PingKind, { icon: string; label: string }>> = {
  danger: { icon: 'ping_danger', label: 'Danger' },
  dada_here: { icon: 'ping_dada', label: 'Dada is here' },
  need_help: { icon: 'ping_help', label: 'Needs help' },
  found_item: { icon: 'ping_item', label: 'Found something' },
};

const PING_MS = 6000;
const TOAST_MS = 4500;
const MAX_TOASTS = 4;
const STOREY_NAMES: Readonly<Record<Storey, string>> = {
  1: 'Foundation Hall', 2: 'Living Quarters', 3: 'Mason’s Workshop', 4: 'Servants’ Labyrinth', 5: 'Attic Belfry',
};
const TIER_LABEL = { silent: 'Silent', low: 'Quiet', medium: 'Noticeable', high: 'Loud', very_high: 'He heard that' } as const;

export interface HudFrame {
  state: FilteredRoomState;
  /** Null while spectating. */
  me: PlayerState | null;
  storey: Storey;
  dada: DadaMistriState | null;
  bridgeProgress: number | null;
  serverNowMs: number;
  prompts: Array<{ key: string; label: string; isPossible: boolean; action?: string; targetId?: string }>;
  isTouch?: boolean;
  throwPower: number;
  hasCrossed: boolean;
  needsClick: boolean;
  spectator: { label: string; mode: 'pov' | 'cams' } | null;
  pingMs: number | null;
  voice: { isEnabled: boolean; isMuted: boolean; hasMicrophone: boolean; rms: number };
}

interface Marker { element: HTMLElement; at: Point3; endsAtMs: number }

const KEY_IDS = ['key_1', 'key_2'] as const;
const DOOR_IDS = ['door_1', 'door_2'] as const;
const SUPPLY_KINDS = ['bricks', 'cement', 'mason_tools'] as const;

/** One line per thing the team still has to do, in the order it has to happen. */
export function escapeObjectives(mode: FilteredEscapeModeState, bridgeProgress: number): Array<{ text: string; isDone: boolean }> {
  const { doors, hoseState, faucetValveOpen, suppliesDelivered } = mode;
  const door = (id: 'door_1' | 'door_2', name: string): { text: string; isDone: boolean } => {
    const { unlocked, keyInserted, puzzleSolved } = doors[id];
    const missing = [!keyInserted && 'key', !puzzleSolved && 'puzzle'].filter(Boolean).join(' and ');
    return { text: unlocked ? `${name} open` : `${name}: needs ${missing}`, isDone: unlocked };
  };
  const delivered = SUPPLY_KINDS.filter((kind) => suppliesDelivered[kind]).length;
  return [
    door('door_1', 'Outer vault door'),
    door('door_2', 'Inner vault door'),
    { text: `Supplies at the bridge ${delivered}/${SUPPLY_KINDS.length}`, isDone: delivered === SUPPLY_KINDS.length },
    {
      text: hoseState === 'unattached' ? 'Hose on the faucet' : hoseState === 'attached_to_faucet' ? 'Run the hose to the bridge' : 'Hose connected',
      isDone: hoseState === 'connected_to_bridge',
    },
    { text: faucetValveOpen ? 'Water running' : 'Open the faucet valve', isDone: faucetValveOpen },
    { text: bridgeProgress >= 100 ? 'Cross the bridge!' : 'Build the bridge', isDone: bridgeProgress >= 100 },
  ];
}

/** Compare displayed fields in order, reusing the same storage even for variable-length lists. */
class DisplayFields {
  private readonly values: Array<string | number | boolean | null> = [];
  private index = 0;
  private dirty = false;

  add(value: string | number | boolean | null): void {
    if (this.values[this.index] !== value) {
      this.values[this.index] = value;
      this.dirty = true;
    }
    this.index++;
  }

  changed(): boolean {
    const changed = this.dirty || this.index !== this.values.length;
    this.values.length = this.index;
    this.index = 0;
    this.dirty = false;
    return changed;
  }
}

export class GameHUD {
  private readonly root: HTMLElement;
  private readonly storey = h('p', { class: 'storey' });
  private readonly lives = h('p', { class: 'lives' });
  private readonly tracker = h('div', { class: 'tracker' });
  private readonly prompts = h('div', { class: 'prompts', role: 'status' });
  private readonly card = h('div', { class: 'slot' });
  private readonly throwBar = h('div', { class: 'throw' }, h('i'));
  private readonly meter = h('div', { class: 'meter', 'aria-hidden': 'true' });
  private readonly meterNeedle = h('i');
  private readonly meterLabel = h('small');
  private readonly rings = Array.from({ length: 6 }, () => h('b'));
  private readonly toasts = h('div', { class: 'toasts', role: 'log' });
  private readonly markers = h('div', { class: 'markers' });
  private readonly center = h('div', { class: 'center', role: 'alert' });
  private readonly crosshair = h('div', { class: 'crosshair', 'aria-hidden': 'true' });
  private readonly overlay = h('div', { class: 'occupancy' });
  private readonly status = h('p', { class: 'status' });
  private readonly voiceIcon = icon(iconUrl('voice_off'), 'Voice');
  private readonly activeMarkers: Marker[] = [];
  private readonly trackerFields = new DisplayFields();
  private readonly occupancyFields = new DisplayFields();
  private readonly promptFields = new DisplayFields();
  private centerTitle = '';
  private centerText = '';
  private slotId: string | null | undefined;
  private meterSilent = false;
  private readonly voiceButton: HTMLButtonElement;
  private readonly spectatorControls: HTMLElement;
  private struggles = 0;
  private result: { title: string; text: string } | null = null;

  private readonly leaveButton: HTMLButtonElement;

  constructor(parent: HTMLElement, onLeave: () => void, hooks: {
    onToggleVoice?: () => void;
    onSpectatorCycle?: (step: 1 | -1) => void;
    onSpectatorToggleCams?: () => void;
  } = {}) {
    this.voiceButton = h('button', {
      class: 'top-right', disabled: true, 'aria-label': 'Toggle voice', onclick: () => hooks.onToggleVoice?.(),
    }, this.voiceIcon, this.status);
    this.spectatorControls = h('div', { class: 'row' },
      h('button', { onclick: () => hooks.onSpectatorCycle?.(-1) }, 'Prev'),
      h('button', { onclick: () => hooks.onSpectatorCycle?.(1) }, 'Next'),
      h('button', { onclick: () => hooks.onSpectatorToggleCams?.() }, 'Castle Cams'));
    this.leaveButton = h('button', { class: 'quiet leave', onclick: onLeave }, 'Leave', h('span', {}, ' the castle'));
    this.meter.append(...this.rings, this.meterNeedle, this.meterLabel);
    this.root = h('div', { class: 'hud', hidden: true },
      this.markers, this.crosshair, h('div', { class: 'top-left' }, this.storey, this.lives, this.overlay), this.tracker, this.toasts,
      this.center, h('div', { class: 'bottom' }, this.prompts, this.throwBar), this.card, this.meter,
      this.voiceButton, this.leaveButton);
    parent.append(this.root);
  }

  show(isShown: boolean): void {
    setShown(this.root, isShown);
  }

  reset(): void {
    this.result = null;
    this.struggles = 0;
    this.toasts.replaceChildren();
    for (const { element } of this.activeMarkers.splice(0)) element.remove();
  }

  /** Somebody who joins a running match has to wait for the castle. */
  showLoading(text: string): void {
    this.setCenter('', text);
  }

  toast(text: string, tone: 'info' | 'warning' | 'good' = 'info'): void {
    const element = h('p', { class: tone }, text);
    this.toasts.append(element);
    while (this.toasts.childElementCount > MAX_TOASTS) this.toasts.firstElementChild?.remove();
    setTimeout(() => element.remove(), TOAST_MS);
  }

  ping(kind: PingKind, name: string, at: Point3, nowMs: number): void {
    const { icon: iconName, label } = PING_ART[kind];
    const element = h('div', { class: `marker ${kind}` }, icon(iconUrl(iconName)), h('span', {}, name));
    this.markers.append(element);
    this.activeMarkers.push({ element, at, endsAtMs: nowMs + PING_MS });
    this.toast(`${name}: ${label}`);
  }

  countStruggle(): void {
    this.struggles += 1;
  }

  showResult(winnerIds: readonly string[], reason: string, seats: readonly LobbySeat[], selfId: string): void {
    const names = winnerIds.map((id) => seats.find((seat) => seat.id === id)?.name ?? 'Somebody').join(', ');
    const text: Record<string, string> = {
      escaped: `Across the bridge: ${names}`, all_caught: 'Nobody made it out.', last_survivor: `Last one standing: ${names}`,
      draw: `They fell together: ${names}`, no_survivors: 'The castle keeps everyone.', time_expired: `Still standing at dawn: ${names}`,
      server_error: 'The round ended because of a server error.',
    };
    const title = winnerIds.includes(selfId) ? 'You survived' : winnerIds.length > 0 ? 'The round is over' : 'He wins';
    this.result = { title, text: text[reason] ?? names };
  }

  update(frame: HudFrame, meter: NoiseMeterController, project: (at: Point3) => { x: number; y: number } | null, nowMs: number): void {
    const { state, me, storey, spectator } = frame;
    setText(this.storey, `Storey ${storey} · ${STOREY_NAMES[storey]}`);
    setShown(this.lives, me !== null);
    if (me) {
      const isLast = state.config.catchRule === 'two_strikes' && me.livesRemaining === 1;
      setText(this.lives, state.config.catchRule === 'two_strikes' ? `Lives ${'♦'.repeat(me.livesRemaining)}${isLast ? ' last one' : ''}` : '');
    }
    this.drawTracker(frame);
    this.drawOccupancy(frame);
    this.drawPrompts(frame);
    this.drawSlot(me?.heldItem ?? null, me !== null);
    this.drawMeter(meter, me !== null);
    this.drawMarkers(project, nowMs);
    this.drawCenter(frame);

    const touch = frame.isTouch === true;
    setShown(this.crosshair, me !== null && (touch || me.capturedCellId === null) && !frame.needsClick);
    this.root.classList.toggle('touch', touch);
    if (this.voiceButton.disabled === touch) this.voiceButton.disabled = !touch;
    setShown(this.leaveButton, touch || frame.needsClick || spectator !== null);
    setShown(this.throwBar, frame.throwPower > 0);
    if (frame.throwPower > 0) (this.throwBar.firstElementChild as HTMLElement).style.width = `${frame.throwPower * 100}%`;
    setText(this.status, frame.pingMs === null ? '' : `${Math.round(frame.pingMs)} ms`);
    const { voice } = frame;
    const voiceUrl = iconUrl(voice.isEnabled && !voice.isMuted && voice.hasMicrophone ? 'voice_on' : 'voice_off');
    if (this.voiceIcon.getAttribute('src') !== voiceUrl) this.voiceIcon.src = voiceUrl;
    this.voiceIcon.classList.toggle('speaking', voice.rms >= 0.05);
    this.root.classList.toggle('spectating', spectator !== null);
  }

  private drawTracker({ state, serverNowMs, bridgeProgress }: HudFrame): void {
    const { mode } = state;
    this.trackerFields.add(mode?.mode ?? null);
    if (mode?.mode === 'survival') this.drawSurvival(mode, serverNowMs);
    else if (mode?.mode === 'escape') this.drawEscape(mode, Math.round(bridgeProgress ?? mode.bridgeProgress), state);
    else if (this.trackerFields.changed()) this.tracker.replaceChildren();
  }

  private drawSurvival(mode: SurvivalModeState, now: number): void {
    const fields = this.trackerFields;
    fields.add(Math.ceil((mode.matchEndsAtMs - now) / 1000));
    fields.add(mode.warningStorey);
    const deadline = mode.warningStorey !== null && mode.warningEndsAtMs !== null ? mode.warningEndsAtMs : mode.nextLockdownAtMs;
    fields.add(deadline === null ? null : Math.ceil((deadline - now) / 1000));
    fields.add(mode.suddenDeath);
    fields.add(mode.alivePlayerCount);
    for (const storey of mode.lockedStoreys) fields.add(storey);
    if (!fields.changed()) return;
    const left = formatClock(mode.matchEndsAtMs - now);
    const lockdown = mode.warningStorey !== null && mode.warningEndsAtMs !== null
      ? `Storey ${mode.warningStorey} seals in ${formatClock(mode.warningEndsAtMs - now)}`
      : mode.nextLockdownAtMs !== null ? `Next lockdown in ${formatClock(mode.nextLockdownAtMs - now)}` : 'The final ward is sealed';
    const isWarning = mode.warningStorey !== null;
    this.tracker.replaceChildren(
      h('p', { class: 'big' }, left),
      h('p', {}, `${mode.alivePlayerCount} alive`),
      h('p', { class: isWarning ? 'warning' : '' }, lockdown),
      h('div', { class: 'row tower', 'aria-label': 'Storeys' }, ...STOREYS.map((storey) => h('span', {
        class: mode.lockedStoreys.includes(storey) ? 'locked' : storey === mode.warningStorey ? 'closing' : '',
      }, String(storey)))),
      ...(mode.suddenDeath ? [h('p', { class: 'warning' }, 'Sudden death: he is relentless')] : []),
    );
  }

  private drawEscape(mode: FilteredEscapeModeState, progress: number, { players }: FilteredRoomState): void {
    const fields = this.trackerFields;
    fields.add(progress);
    for (const id of KEY_IDS) {
      const key = mode.keys[id];
      fields.add(key.status);
      fields.add(key.holderId);
    }
    for (const id of DOOR_IDS) {
      const door = mode.doors[id];
      fields.add(door.unlocked);
      fields.add(door.keyInserted);
      fields.add(door.puzzleSolved);
    }
    fields.add(mode.hoseState);
    fields.add(mode.faucetValveOpen);
    for (const kind of SUPPLY_KINDS) fields.add(mode.suppliesDelivered[kind]);
    for (const player of players) {
      if (player.id === mode.keys.key_1.holderId || player.id === mode.keys.key_2.holderId) {
        fields.add(player.id);
        fields.add(player.name);
      }
    }
    if (!fields.changed()) return;
    const keys = KEY_IDS.map((id) => {
      const { status, holderId } = mode.keys[id];
      const holder = players.find((player) => player.id === holderId)?.name ?? 'somebody';
      const where = { hidden: 'hidden', flying: 'in flight!', held: `with ${holder}`, dropped: 'dropped', used: 'in its lock' }[status];
      return `${id === 'key_1' ? 'Outer' : 'Inner'} key ${where}`;
    });
    const objectives = escapeObjectives(mode, progress);
    this.tracker.replaceChildren(
      ...keys.map((text) => h('p', { class: 'key' }, icon(iconUrl('key')), text)),
      h('ul', {}, ...objectives.map(({ text, isDone }) => h('li', { class: isDone ? 'done' : '' }, text))),
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(progress), 'aria-label': 'Bridge' }, h('i', { style: `width: ${progress}%` })),
      h('small', {}, `Bridge ${progress}%`),
    );
  }

  /** Spectators see who is on which storey; survivors never do. */
  private drawOccupancy({ spectator, state, dada, isTouch = false }: HudFrame): void {
    setShown(this.overlay, spectator !== null);
    if (!spectator) return;
    const fields = this.occupancyFields;
    fields.add(isTouch);
    fields.add(spectator.mode);
    fields.add(spectator.label);
    fields.add(dada?.storey ?? null);
    for (const player of state.players) {
      if (player.role !== 'player') continue;
      fields.add(player.name);
      fields.add(player.storey);
      fields.add(player.capturedCellId);
    }
    if (!fields.changed()) return;
    const storeys = storeyOccupancy(state.players, dada);
    this.overlay.replaceChildren(
      h('p', { class: 'watching' }, icon(iconUrl('cam_eye')), spectator.mode === 'pov' ? `Watching ${spectator.label}` : `Castle cam: ${spectator.label}`),
      h('table', {}, h('tbody', {}, ...storeys.map(({ storey, players, hasDada }) => h('tr', {}, h('th', { scope: 'row' }, String(storey)),
        h('td', {}, ...players.map(({ name, capturedCellId }) => h('span', { class: capturedCellId ? 'caught' : '' }, name)),
          hasDada && h('span', { class: 'dada' }, 'Dada Mistri')))))),
      isTouch ? this.spectatorControls : h('small', {}, '← → switch · Tab castle cams'),
    );
  }

  private drawPrompts({ prompts }: HudFrame): void {
    for (const prompt of prompts) {
      this.promptFields.add(prompt.key);
      this.promptFields.add(prompt.label);
      this.promptFields.add(prompt.isPossible);
    }
    if (!this.promptFields.changed()) return;
    this.prompts.replaceChildren(...prompts.map(({ key, label, isPossible }) =>
      h('p', { class: isPossible ? '' : 'impossible' }, h('kbd', {}, key), label)));
  }

  private drawSlot(item: ItemRef | null, isShown: boolean): void {
    setShown(this.card, isShown);
    const id = item?.entityId ?? null;
    if (this.slotId === id) return;
    this.slotId = id;
    if (!item) {
      this.card.replaceChildren(h('strong', {}, 'Empty hand'), h('small', {}, 'One item at a time'));
      return;
    }
    const art = ITEM_ART[item.kind];
    this.card.replaceChildren(icon(iconUrl(art.icon)), h('strong', {}, art.label),
      h('small', { class: item.isHeavyCargo ? 'heavy' : '' }, item.isHeavyCargo ? 'Heavy: slow, no tunnels' : 'Q to drop'));
  }

  private drawMeter(meter: NoiseMeterController, isShown: boolean): void {
    setShown(this.meter, isShown);
    if (!isShown) return;
    const { level, tier, ripples } = meter;
    const silent = level === 0 && ripples.length === 0;
    if (silent && this.meterSilent) return;
    this.meterSilent = silent;
    if (this.meter.dataset.tier !== tier) this.meter.dataset.tier = tier;
    this.meterNeedle.style.transform = `scale(${0.25 + (level / 100) * 0.75})`;
    setText(this.meterLabel, TIER_LABEL[tier]);
    this.rings.forEach((ring, index) => {
      const ripple = ripples[index];
      ring.style.opacity = ripple ? String((1 - ripple.age) * (ripple.isOwn ? 0.9 : 0.4)) : '0';
      if (ripple) ring.style.transform = `scale(${0.3 + ripple.age * (0.5 + ripple.strength)})`;
    });
  }

  private drawMarkers(project: (at: Point3) => { x: number; y: number } | null, nowMs: number): void {
    for (let index = this.activeMarkers.length - 1; index >= 0; index -= 1) {
      const { element, at, endsAtMs } = this.activeMarkers[index]!;
      if (nowMs >= endsAtMs) {
        element.remove();
        this.activeMarkers.splice(index, 1);
        continue;
      }
      const spot = project({ x: at.x, y: at.y + 1.2, z: at.z });
      element.style.visibility = spot ? 'visible' : 'hidden';
      if (spot) element.style.transform = `translate(${spot.x.toFixed(1)}px, ${spot.y.toFixed(1)}px)`;
    }
  }

  private drawCenter({ state, me, hasCrossed, needsClick, spectator, isTouch }: HudFrame): void {
    if (me?.capturedCellId == null) this.struggles = 0;
    let title = '';
    let text = '';
    if (this.result) ({ title, text } = this.result);
    else if (hasCrossed) [title, text] = ['You are across', 'Waiting for the others. They have 20 seconds.'];
    else if (me?.capturedCellId != null) {
      title = 'Walled in';
      text = state.config.mode === 'survival'
        ? `${isTouch ? 'Tap Struggle' : 'Hammer Space'} to force the lock. It is loud, and he is listening. (${this.struggles} blows)` : 'Only a teammate can open the cell from outside.';
    } else if (me && needsClick) [title, text] = ['', 'Click to look around, or hold and drag'];
    else if (spectator && state.viewerRole === 'eliminated_spectator') text = 'He has you. You can still watch.';
    this.setCenter(title, text);
  }

  private setCenter(title: string, text: string): void {
    if (this.centerTitle === title && this.centerText === text) return;
    this.centerTitle = title;
    this.centerText = text;
    this.center.replaceChildren();
    if (title) this.center.append(h('h2', {}, title));
    if (text) this.center.append(h('p', {}, text));
    this.center.classList.toggle('quiet', !title);
  }
}
