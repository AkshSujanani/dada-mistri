import { IDLE_INTENT, type MoveIntent } from './LocalPlayerController.js';

export type GameAction =
  | 'use' | 'drop' | 'kick' | 'slam' | 'struggle' | 'mic' | 'next_view' | 'previous_view' | 'toggle_cams'
  | 'ping_danger' | 'ping_dada' | 'ping_help' | 'ping_item';

const ACTION_KEYS: Readonly<Record<string, GameAction>> = {
  KeyE: 'use', KeyQ: 'drop', KeyR: 'kick', KeyX: 'slam', Space: 'struggle', KeyV: 'mic',
  ArrowRight: 'next_view', ArrowLeft: 'previous_view', Tab: 'toggle_cams',
  Digit1: 'ping_danger', Digit2: 'ping_dada', Digit3: 'ping_help', Digit4: 'ping_item',
};
const TOUCH_LOOK_SPEED = 0.0055;
const LOOK_SPEED = 0.0022;
/** Holding the button this long throws with full power. */
const FULL_THROW_MS = 900;

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;

const PRIMARY = 0;

/**
 * Keyboard, mouse and touch. Crouch is on C, because Ctrl+W would close the browser tab.
 *
 * Buttons are read from pointer events, since the browser leaves out `mousedown` and `mouseup` when
 * anything on the page cancels `pointerdown`. Where the mouse cannot be captured, dragging looks around.
 */
export class InputBindings {
  onAction: ((action: GameAction) => void) | null = null;
  onLook: ((right: number, up: number) => void) | null = null;
  /** `power` is 0 to 1. */
  onThrow: ((power: number) => void) | null = null;
  flashlight = true;
  touchSprint = false;
  touchCrouch = false;
  private touchX = 0;
  private touchZ = 0;
  private throwPointerId?: number;

  private currentMode: 'play' | 'watch' | 'off' = 'off';
  private readonly held = new Set<string>();
  private throwStartedAtMs: number | null = null;
  /** The pointer that looks around while the mouse is not captured, and where it was last. */
  private drag: { pointerId: number; x: number; y: number } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (event) => this.keyDown(event));
    window.addEventListener('keyup', ({ code }) => this.held.delete(code));
    window.addEventListener('blur', () => this.release());
    document.addEventListener('mousemove', ({ movementX, movementY }) => {
      if (this.isLocked) this.onLook?.(movementX * LOOK_SPEED, -movementY * LOOK_SPEED);
    });
    document.addEventListener('pointerlockchange', () => {
      this.drag = null;
      if (!this.isLocked) this.release();
    });
    canvas.addEventListener('pointerdown', (event) => this.pointerDown(event));
    // Some browsers only capture the mouse on a completed click.
    canvas.addEventListener('click', (event) => this.capture(event));
    window.addEventListener('pointermove', (event) => this.pointerMove(event));
    window.addEventListener('pointerup', (event) => {
      if (event.pointerId === this.drag?.pointerId) this.drag = null;
      this.endThrow(event.pointerId);
    });
    window.addEventListener('pointercancel', ({ pointerId }) => {
      if (pointerId === this.drag?.pointerId) this.drag = null;
      this.cancelThrow(pointerId);
    });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  /** `play` moves and looks, `watch` only switches views, `off` is for menus and puzzles. */
  get mode(): 'play' | 'watch' | 'off' {
    return this.currentMode;
  }

  set mode(mode: 'play' | 'watch' | 'off') {
    this.currentMode = mode;
    if (mode !== 'play') this.release();
    // A lobby or puzzle field that was just hidden may still have the focus and swallow the keys.
    if (mode !== 'off') this.focus();
  }

  get isLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  /** 0 to 1 while the throw button is held, otherwise 0. */
  get throwPower(): number {
    return this.throwStartedAtMs === null ? 0 : Math.min((performance.now() - this.throwStartedAtMs) / FULL_THROW_MS, 1);
  }

  get intent(): MoveIntent {
    if (this.mode !== 'play') return { ...IDLE_INTENT, flashlight: this.flashlight };
    const axis = (positive: string, negative: string): number => Number(this.held.has(positive)) - Number(this.held.has(negative));
    return {
      moveX: axis('KeyD', 'KeyA') || this.touchX,
      moveZ: axis('KeyW', 'KeyS') || this.touchZ,
      sprint: this.touchSprint || this.held.has('ShiftLeft') || this.held.has('ShiftRight'),
      crouch: this.touchCrouch || this.held.has('KeyC'),
      flashlight: this.flashlight,
    };
  }

  setTouchMove(moveX: number, moveZ: number): void {
    this.touchX = Math.max(-1, Math.min(1, moveX));
    this.touchZ = Math.max(-1, Math.min(1, moveZ));
  }

  setTouchSprint(active: boolean): void { this.touchSprint = active; }
  setTouchCrouch(active: boolean): void { this.touchCrouch = active; }
  toggleFlashlight(): void { this.flashlight = !this.flashlight; }
  triggerAction(action: GameAction): void {
    if (this.mode !== 'off') this.onAction?.(action);
  }

  lock(): void {
    // The browser may refuse, for example without a recent click. The next click on the canvas tries again.
    void (async () => this.canvas.requestPointerLock())().catch(() => {});
  }

  unlock(): void {
    if (this.isLocked) document.exitPointerLock();
  }

  private release(): void {
    this.held.clear();
    this.setTouchMove(0, 0);
    this.touchSprint = this.touchCrouch = false;
    this.cancelThrow();
    this.drag = null;
  }

  private focus(): void {
    this.canvas.focus({ preventScroll: true });
  }

  /** Captures the mouse. Touches cannot be captured; they only drag. */
  private capture({ button, pointerType }: MouseEvent & { pointerType?: string }): void {
    if (this.mode !== 'play' || this.isLocked) return;
    this.focus();
    if (button === PRIMARY && pointerType !== 'touch') this.lock();
  }

  private pointerDown(event: PointerEvent): void {
    if (this.mode !== 'play') return;
    if (this.isLocked) {
      if (event.button === PRIMARY) this.beginThrow(event.pointerId);
      return;
    }
    this.drag ??= { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    this.capture(event);
  }

  private pointerMove(event: PointerEvent): void {
    // While one button is held, pressing or releasing another one is reported as a move.
    if (event.pointerType !== 'touch' && event.button === PRIMARY) {
      if ((event.buttons & 1) === 0) this.endThrow(event.pointerId);
      else if (this.isLocked && this.mode === 'play') this.beginThrow(event.pointerId);
    }

    const { drag } = this;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (this.isLocked || this.mode !== 'play' || (event.pointerType !== 'touch' && event.buttons === 0)) {
      this.drag = null;
      return;
    }
    const { clientX, clientY, movementX, movementY } = event;
    const [right, down] = movementX || movementY ? [movementX, movementY] : [clientX - drag.x, clientY - drag.y];
    Object.assign(drag, { x: clientX, y: clientY });
    const speed = event.pointerType === 'touch' ? TOUCH_LOOK_SPEED : LOOK_SPEED;
    if (right || down) this.onLook?.(right * speed, -down * speed);
  }

  beginThrow(pointerId?: number): void {
    if (this.mode !== 'play' || this.throwStartedAtMs !== null) return;
    this.throwPointerId = pointerId;
    this.throwStartedAtMs = performance.now();
  }

  cancelThrow(pointerId?: number): void {
    if (pointerId !== undefined && pointerId !== this.throwPointerId) return;
    this.throwPointerId = undefined;
    this.throwStartedAtMs = null;
  }

  endThrow(pointerId?: number): void {
    if (this.throwStartedAtMs === null || pointerId !== this.throwPointerId) return;
    const power = this.throwPower;
    this.cancelThrow();
    this.onThrow?.(power);
  }

  private keyDown(event: KeyboardEvent): void {
    if (isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
    const action = ACTION_KEYS[event.code];
    if (this.mode === 'off') return;
    if (action === 'toggle_cams' || action === 'struggle') event.preventDefault();
    // Also on repeats, for a key that was already down when the match began or a puzzle closed.
    this.held.add(event.code);
    if (event.repeat) return;
    if (event.code === 'KeyF') this.toggleFlashlight();
    if (action) this.triggerAction(action);
  }
}
