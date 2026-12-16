import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputBindings } from '../src/player/InputBindings.js';

type Fields = Record<string, unknown>;

/** Enough of the DOM for `InputBindings`. Events on the canvas bubble to the document and the window. */
class FakeNode extends EventTarget {
  constructor(private readonly parent: FakeNode | null = null) {
    super();
  }

  fire(type: string, fields: Fields = {}): Event {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    for (let node: FakeNode | null = this; node; node = node.parent) node.dispatchEvent(event);
    return event;
  }
}

class FakeInput extends FakeNode {}

let page: FakeNode & { pointerLockElement: unknown; exitPointerLock: () => void };
let canvas: FakeNode & { requestPointerLock: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> };
let input: InputBindings;
let onLook: ReturnType<typeof vi.fn<(right: number, up: number) => void>>;
let onThrow: ReturnType<typeof vi.fn<(power: number) => void>>;

function setLocked(isLocked: boolean): void {
  page.pointerLockElement = isLocked ? canvas : null;
  page.fire('pointerlockchange');
}

const mouse = (button: number, buttons: number, fields: Fields = {}): Fields => ({
  pointerId: 1, pointerType: 'mouse', button, buttons, clientX: 100, clientY: 100, movementX: 0, movementY: 0, ...fields,
});

/** Like a browser, which leaves out the mouse event when the pointer event was cancelled. */
function press(fields: Fields = mouse(0, 1)): void {
  if (!canvas.fire('pointerdown', fields).defaultPrevented) canvas.fire('mousedown', fields);
}

function release(fields: Fields = mouse(0, 0)): void {
  if (!canvas.fire('pointerup', fields).defaultPrevented) canvas.fire('mouseup', fields);
  canvas.fire('click', fields);
}

/** A mouse movement is reported as both kinds of event. */
function move(fields: Fields): void {
  canvas.fire('pointermove', fields);
  canvas.fire('mousemove', fields);
}

beforeEach(() => {
  const root = new FakeNode();
  page = Object.assign(new FakeNode(root), { pointerLockElement: null as unknown, exitPointerLock: () => setLocked(false) });
  canvas = Object.assign(new FakeNode(page), { requestPointerLock: vi.fn(() => Promise.resolve()), focus: vi.fn() });
  vi.stubGlobal('window', root);
  vi.stubGlobal('document', page);
  for (const name of ['HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement']) vi.stubGlobal(name, FakeInput);
  input = new InputBindings(canvas as unknown as HTMLCanvasElement);
  onLook = vi.fn();
  onThrow = vi.fn();
  input.onLook = onLook;
  input.onThrow = onThrow;
  input.mode = 'play';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('capturing the mouse', () => {
  it('happens on pointerdown, even when somebody else cancels that event', () => {
    canvas.addEventListener('pointerdown', (event) => event.preventDefault());
    canvas.focus.mockClear();
    press();
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(1);
    expect(canvas.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('is tried again on click, unless pointerdown was enough', () => {
    press();
    release();
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(2);

    press();
    setLocked(true);
    release();
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(3);
  });

  it('is left alone outside play, for other buttons and for touches', () => {
    press(mouse(2, 2));
    press({ ...mouse(0, 1), pointerType: 'touch' });
    for (const mode of ['off', 'watch'] as const) {
      input.mode = mode;
      press();
      release();
    }
    expect(canvas.requestPointerLock).not.toHaveBeenCalled();
  });

  it('survives a browser that refuses', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    canvas.requestPointerLock.mockImplementationOnce(() => Promise.reject(new Error('refused')));
    press();
    canvas.requestPointerLock.mockImplementationOnce(() => {
      throw new Error('refused');
    });
    expect(() => release()).not.toThrow();
    page.fire('pointerlockerror');
    await new Promise((resolve) => setTimeout(resolve));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('looking around', () => {
  it('follows every movement once while the mouse is captured', () => {
    setLocked(true);
    move(mouse(-1, 0, { movementX: 10, movementY: -5 }));
    expect(onLook).toHaveBeenCalledTimes(1);
    const [right, up] = onLook.mock.calls[0]!;
    expect(right).toBeCloseTo(0.022);
    expect(up).toBeCloseTo(0.011);
  });

  it('needs a held button while the mouse is not captured', () => {
    move(mouse(-1, 0, { movementX: 10 }));
    expect(onLook).not.toHaveBeenCalled();
    press();
    move(mouse(-1, 1, { movementX: 10, movementY: 5 }));
    expect(onLook).toHaveBeenCalledTimes(1);
    expect(onLook.mock.calls[0]![0]).toBeCloseTo(0.022);
    expect(onLook.mock.calls[0]![1]).toBeCloseTo(-0.011);
    release();
    move(mouse(-1, 0, { movementX: 10 }));
    expect(onLook).toHaveBeenCalledTimes(1);
  });

  it('drags by position where movementX and movementY are always 0', () => {
    press(mouse(2, 2));
    move(mouse(-1, 2, { clientX: 110, clientY: 100 }));
    move(mouse(-1, 2, { clientX: 110, clientY: 80 }));
    expect(onLook.mock.calls.map((call) => call.map((value) => Number(value.toFixed(3)) + 0))).toEqual([[0.022, 0], [0, 0.044]]);
  });

  it('stops dragging when the release was missed, the pointer is cancelled or the mode changes', () => {
    const drag = (): void => move(mouse(-1, 1, { movementX: 10 }));
    press();
    move(mouse(-1, 0, { movementX: 10 }));
    drag();
    press();
    canvas.fire('pointercancel', mouse(0, 0));
    drag();
    press();
    input.mode = 'off';
    drag();
    expect(onLook).not.toHaveBeenCalled();
  });

  it('does not count a movement twice when the mouse is captured during a drag', () => {
    press();
    setLocked(true);
    move(mouse(-1, 1, { movementX: 10 }));
    expect(onLook).toHaveBeenCalledTimes(1);
  });
});

describe('throwing', () => {
  it('needs a press while captured, so the click that captures the mouse never throws', () => {
    press();
    setLocked(true);
    release();
    expect(onThrow).not.toHaveBeenCalled();

    vi.useFakeTimers({ toFake: ['performance'] });
    press();
    vi.advanceTimersByTime(450);
    expect(input.throwPower).toBeCloseTo(0.5);
    release();
    expect(onThrow).toHaveBeenCalledTimes(1);
    expect(onThrow.mock.calls[0]![0]).toBeCloseTo(0.5);
    expect(input.throwPower).toBe(0);
  });

  it('only listens to the left button, also while another one is held', () => {
    setLocked(true);
    press(mouse(2, 2));
    release(mouse(2, 0));
    expect(onThrow).not.toHaveBeenCalled();

    press(mouse(2, 2));
    canvas.fire('pointermove', mouse(0, 3));
    canvas.fire('pointermove', mouse(-1, 3, { movementX: 4 }));
    expect(onThrow).not.toHaveBeenCalled();
    canvas.fire('pointermove', mouse(0, 2));
    expect(onThrow).toHaveBeenCalledTimes(1);
    release(mouse(2, 0));
    expect(onThrow).toHaveBeenCalledTimes(1);
  });

  it('is called off when the mouse is freed or the pointer is cancelled', () => {
    setLocked(true);
    press();
    canvas.fire('pointercancel', mouse(0, 0));
    release();
    press();
    setLocked(false);
    release();
    expect(onThrow).not.toHaveBeenCalled();
  });
});

describe('moving', () => {
  it.each([
    ['KeyW', { moveX: 0, moveZ: 1 }], ['KeyS', { moveX: 0, moveZ: -1 }],
    ['KeyA', { moveX: -1, moveZ: 0 }], ['KeyD', { moveX: 1, moveZ: 0 }],
  ])('%s moves while it is held, whether or not the mouse is captured', (code, expected) => {
    for (const isLocked of [false, true]) {
      setLocked(isLocked);
      canvas.fire('keydown', { code });
      expect(input.intent).toMatchObject(expected);
      canvas.fire('keyup', { code });
      expect(input.intent).toMatchObject({ moveX: 0, moveZ: 0 });
    }
  });

  it('picks up a key that was already down when play began', () => {
    input.mode = 'off';
    canvas.fire('keydown', { code: 'KeyD' });
    input.mode = 'play';
    expect(input.intent.moveX).toBe(0);
    canvas.fire('keydown', { code: 'KeyD', repeat: true });
    expect(input.intent.moveX).toBe(1);
  });

  it('takes the focus from hidden fields when play begins, but not in menus', () => {
    canvas.focus.mockClear();
    input.mode = 'off';
    expect(canvas.focus).not.toHaveBeenCalled();
    input.mode = 'play';
    expect(canvas.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

describe('touch input', () => {
  it('keeps an unlocked camera drag and charged throw independent of other fingers', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const finger = (pointerId: number) => mouse(0, 0, { pointerId, pointerType: 'touch' });
    press(finger(2));
    input.beginThrow(3);
    canvas.fire('pointercancel', finger(4));
    release(finger(5));
    vi.advanceTimersByTime(450);
    move({ ...finger(2), clientX: 110 });
    expect(onLook.mock.calls[0]![0]).toBeCloseTo(0.055);
    expect(onThrow).not.toHaveBeenCalled();
    input.endThrow(2);
    expect(input.throwPower).toBeCloseTo(0.5);
    input.endThrow(3);
    release(finger(3));
    expect(onThrow).toHaveBeenCalledTimes(1);
    expect(onThrow.mock.calls[0]![0]).toBeCloseTo(0.5);
    move({ ...finger(2), clientX: 120 });
    expect(onLook).toHaveBeenCalledTimes(2);
    canvas.fire('pointercancel', finger(2));
    move({ ...finger(2), clientX: 130 });
    expect(onLook).toHaveBeenCalledTimes(2);
  });

  it('combines analog movement with keyboard overrides and clears held inputs in menus', () => {
    input.setTouchMove(-0.6, 2);
    input.setTouchSprint(true);
    input.setTouchCrouch(true);
    expect(input.intent).toMatchObject({ moveX: -0.6, moveZ: 1, sprint: true, crouch: true });
    canvas.fire('keydown', { code: 'KeyD' });
    expect(input.intent.moveX).toBe(1);
    canvas.fire('keyup', { code: 'KeyD' });
    expect(input.intent.moveX).toBe(-0.6);
    input.beginThrow(9);
    input.mode = 'off';
    input.mode = 'play';
    input.endThrow(9);
    expect(onThrow).not.toHaveBeenCalled();
    expect(input.intent).toMatchObject({ moveX: 0, moveZ: 0, sprint: false, crouch: false });
  });
});
