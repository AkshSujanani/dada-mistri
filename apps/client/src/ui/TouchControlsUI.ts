import '../touch.css';
import type { RoomConfig } from '@dada-mistri/shared';
import type { InputBindings } from '../player/InputBindings.js';
import { isSabotageKind } from '../player/InteractionRaycaster.js';
import { iconUrl } from '../util/assets.js';
import { h, icon, setShown, setText } from './dom.js';
import type { HudFrame } from './GameHUD.js';

type TouchFrame = Pick<HudFrame, 'me' | 'prompts' | 'throwPower'> & {
  mode: InputBindings['mode'];
  config: Pick<RoomConfig, 'mode'>;
};

export function isTouchDevice(): boolean {
  return !!globalThis.window?.matchMedia?.('(any-pointer: coarse)').matches || globalThis.navigator?.maxTouchPoints > 0;
}

function button(name: string, label: string, press: (event: PointerEvent) => void): HTMLButtonElement {
  const element = h('button', { type: 'button', 'data-control': name, 'aria-label': label }, label);
  element.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    event.preventDefault();
    if (!element.disabled && event.button === 0) press(event);
  });
  return element;
}

function shortLabel(label: string): string {
  const text = label.split(' (')[0]!
    .replace('Arm the sound bait here', 'Arm bait')
    .replace('Insert the key and inspect the lock', 'Insert key')
    .replace('the mason’s lock', 'lock')
    .replace('Connect the hose to the mixer', 'Connect hose')
    .replace('Deliver the ', 'Deliver ');
  return text.length > 22 ? text.slice(0, 21).trimEnd() + '…' : text;
}

function pressed(element: HTMLElement, active: boolean): void {
  if (element.getAttribute('aria-pressed') !== String(active)) element.setAttribute('aria-pressed', String(active));
}

export class TouchControlsUI {
  private readonly root = h('div', { class: 'touch-controls' });
  private readonly knob = h('span');
  private readonly stick = button('stick', 'Move', (event) => {
    if (this.stickPointerId !== null) return;
    this.stickPointerId = event.pointerId;
    this.stick.setPointerCapture?.(event.pointerId);
    this.move(event);
  });
  private stickPointerId: number | null = null;
  private throwPointerId: number | null = null;
  private readonly use = button('use', 'Interact', () => this.input.triggerAction('use'));
  private readonly kick = button('kick', 'Kick', () => this.input.triggerAction('kick'));
  private readonly slam = button('slam', 'Slam', () => this.input.triggerAction('slam'));
  private readonly drop = button('drop', 'Drop', () => this.input.triggerAction('drop'));
  private readonly charge = button('throw', 'Throw', (event) => {
    if (this.throwPointerId !== null) return;
    this.throwPointerId = event.pointerId;
    this.charge.setPointerCapture?.(event.pointerId);
    this.input.beginThrow(event.pointerId);
  });
  private readonly struggle = button('struggle', 'Struggle', () => this.input.triggerAction('struggle'));
  private readonly crouch = button('crouch', 'Crouch', () => this.input.setTouchCrouch(!this.input.touchCrouch));
  private readonly light = button('flashlight', 'Flashlight', () => this.input.toggleFlashlight());
  private readonly menu = h('div', { class: 'touch-pings' });
  private readonly ping = button('ping', 'Ping', () => this.showPings(Boolean(this.menu.hidden)));

  constructor(parent: HTMLElement, private readonly input: InputBindings, private active = isTouchDevice()) {
    this.root.hidden = true;
    this.stick.replaceChildren(this.knob);
    for (const kind of ['danger', 'dada', 'help', 'item'] as const) {
      const action = `ping_${kind}` as const;
      const choice = button(action, `Ping ${kind}`, () => {
        this.input.triggerAction(action);
        this.showPings(false);
      });
      choice.replaceChildren(icon(iconUrl(action)));
      this.menu.append(choice);
    }
    this.showPings(false);
    this.root.append(this.stick, this.struggle,
      h('div', { class: 'touch-tools' }, this.crouch, this.light, this.ping, this.menu),
      h('div', { class: 'touch-actions' },
        h('div', {}, this.kick, this.slam), this.use, h('div', {}, this.drop, this.charge)));
    parent.append(this.root);

    window.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'touch') this.active = true;
    }, true);
    window.addEventListener('pointermove', (event) => this.move(event));
    window.addEventListener('pointerup', (event) => this.finish(event.pointerId, false));
    window.addEventListener('pointercancel', (event) => this.finish(event.pointerId, true));
    window.addEventListener('blur', () => this.hide());
  }

  get isActive(): boolean { return this.active; }

  private showPings(open: boolean): void {
    this.menu.hidden = !open;
    this.ping.setAttribute('aria-expanded', String(open));
  }

  private move(event: PointerEvent): void {
    if (event.pointerId !== this.stickPointerId) return;
    const rect = this.stick.getBoundingClientRect();
    const radius = rect.width / 2;
    if (!radius) return;
    const x = event.clientX - rect.left - radius;
    const z = rect.top + radius - event.clientY;
    const distance = Math.hypot(x, z);
    const scale = distance < radius * 0.12 ? 0 : 1 / Math.max(radius, distance);
    this.input.setTouchMove(x * scale, z * scale);
    this.input.setTouchSprint(distance >= radius * 0.85);
    this.knob.style.transform = `translate(${x * scale * radius * 0.6}px, ${-z * scale * radius * 0.6}px)`;
    pressed(this.stick, this.input.touchSprint);
  }

  private stopStick(): void {
    if (this.stickPointerId === null) return;
    this.stickPointerId = null;
    this.input.setTouchMove(0, 0);
    this.input.setTouchSprint(false);
    this.knob.style.transform = '';
    pressed(this.stick, false);
  }

  private finish(id: number, cancelled: boolean): void {
    if (id === this.stickPointerId) this.stopStick();
    if (id !== this.throwPointerId) return;
    this.throwPointerId = null;
    if (cancelled) this.input.cancelThrow(id);
    else this.input.endThrow(id);
  }

  hide(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.stopStick();
    if (this.throwPointerId !== null) this.finish(this.throwPointerId, true);
    this.showPings(false);
  }

  update({ mode, me, prompts, config, throwPower }: TouchFrame): void {
    if (!this.active || mode !== 'play' || !me) return this.hide();
    setShown(this.root, true);
    const free = me.capturedCellId === null;
    if (!free) this.stopStick();
    setShown(this.stick, free);
    setShown(this.crouch, free);
    setShown(this.light, free);
    pressed(this.crouch, this.input.touchCrouch);
    pressed(this.light, this.input.flashlight);
    setShown(this.struggle, !free && config.mode === 'survival');
    setShown(this.drop, free && !!me.heldItem);
    const canThrow = free && !!me.heldItem && isSabotageKind(me.heldItem.kind);
    if (!canThrow && this.throwPointerId !== null) this.finish(this.throwPointerId, true);
    setShown(this.charge, canThrow);
    if (canThrow) {
      const power = Math.round(throwPower * 100) + '%';
      if (this.charge.style.backgroundSize !== power) this.charge.style.backgroundSize = power;
    }
    for (const [element, action, key] of [[this.use, 'use', 'E'], [this.kick, 'kick', 'R'], [this.slam, 'slam', 'X']] as const) {
      const prompt = free && prompts.find((p) => p.key === key || p.action === action || (key === 'E' && p.action === 'pickup'));
      setShown(element, !!prompt);
      if (!prompt) continue;
      if (element.disabled === prompt.isPossible) element.disabled = !prompt.isPossible;
      if (element === this.use && element.getAttribute('aria-label') !== prompt.label) {
        setText(element, shortLabel(prompt.label));
        element.setAttribute('aria-label', prompt.label);
      }
    }
  }
}
