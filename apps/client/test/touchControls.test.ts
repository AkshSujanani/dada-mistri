import { strict as assert } from 'node:assert';
import { afterEach, it, vi } from 'vitest';
import { InputBindings } from '../src/player/InputBindings.js';
import { TouchControlsUI } from '../src/ui/TouchControlsUI.js';
import { player, roomState } from './helpers.js';

class NodeStub extends EventTarget {
  hidden = false;
  disabled = false;
  style = {};
  textContent = '';
  attributes = new Map<string, string>();
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key); }
  append() {}
  replaceChildren() {}
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 100 }; }
  fire(type: string, pointerId = 1, clientX = 50, clientY = 50) {
    const event = Object.assign(new Event(type, { cancelable: true }), { pointerType: 'touch', pointerId, clientX, clientY, button: 0 });
    this.dispatchEvent(event);
    return event;
  }
}

function setup(active = true) {
  const nodes: NodeStub[] = [];
  const root = new NodeStub();
  vi.stubGlobal('window', root);
  vi.stubGlobal('document', Object.assign(new NodeStub(), { createElement() {
    const node = new NodeStub();
    nodes.push(node);
    return node;
  } }));
  const input = new InputBindings(new NodeStub() as unknown as HTMLCanvasElement);
  input.mode = 'play';
  const actions: string[] = [];
  input.onAction = (action) => actions.push(action);
  input.onThrow = () => actions.push('throw');
  const ui = new TouchControlsUI(document.createElement('div'), input, active);
  const find = (name: string) => nodes.find((node) => node.getAttribute('data-control') === name)!;
  const overlay = nodes.find((node) => node.getAttribute('class') === 'touch-controls')!;
  const frame: Parameters<TouchControlsUI['update']>[0] = {
    mode: 'play', config: roomState().config, prompts: [], me: player(), throwPower: 0,
  };
  ui.update(frame);
  return { root, find, overlay, input, ui, frame, actions };
}

afterEach(() => { vi.unstubAllGlobals(); });

it('activates on touch, normalizes the stick and resets when leaving play', () => {
  const { root, find, overlay, input, ui, frame } = setup(false);
  assert.ok(overlay.hidden);
  root.fire('pointerdown');
  ui.update(frame);
  assert.equal(overlay.hidden, false);
  assert.ok(find('stick').fire('pointerdown', 2, 55).defaultPrevented);
  assert.equal(input.intent.moveX, 0);
  root.fire('pointermove', 2, 50, 10);
  assert.equal(input.intent.moveZ, 0.8);
  assert.equal(input.intent.sprint, false);
  root.fire('pointermove', 2, 50, 7.5);
  assert.ok(input.intent.sprint);
  root.fire('pointermove', 2, 150, -50);
  root.fire('pointerup', 3);
  assert.ok(Math.abs(input.intent.moveX - Math.SQRT1_2) < 1e-6);
  assert.equal(input.intent.moveX, input.intent.moveZ);
  root.fire('pointercancel', 2);
  assert.equal(input.intent.moveZ, 0);
  assert.equal(input.intent.sprint, false);
  find('stick').fire('pointerdown', 4, 99);
  for (const mode of ['watch', 'off'] as const) {
    ui.update({ ...frame, mode });
    assert.ok(overlay.hidden);
    assert.equal(input.intent.moveX, 0);
  }
});

it('shows only relevant prompts and enables available actions', () => {
  const { find, ui, frame, actions } = setup();
  assert.ok(find('use').hidden);
  frame.prompts = [
    { key: 'E', action: 'pickup', label: 'Take brick', isPossible: false },
    { key: 'R', action: 'kick', label: 'Kick', isPossible: true },
  ];
  ui.update(frame);
  assert.ok(find('use').disabled);
  assert.ok(find('slam').hidden);
  find('use').fire('pointerdown');
  frame.prompts[0]!.isPossible = true;
  ui.update(frame);
  assert.equal(find('use').textContent, 'Take brick');
  find('use').fire('pointerdown');
  find('kick').fire('pointerdown');
  assert.deepEqual(actions, ['use', 'kick']);
});

it('charges only sabotage items and replaces gameplay with Struggle in Survival cells', () => {
  const { find, root, ui, frame, actions, input } = setup();
  const item = { entityId: 'one', isHeavyCargo: false };
  frame.me = player({ heldItem: { ...item, kind: 'key_1' } });
  ui.update(frame);
  assert.ok(find('throw').hidden);
  assert.equal(find('drop').hidden, false);
  frame.me.heldItem = { ...item, kind: 'throw_brick' };
  ui.update(frame);
  assert.equal(find('throw').hidden, false);
  input.beginThrow(6);
  find('throw').fire('pointerdown', 5);
  root.fire('pointercancel', 5);
  root.fire('pointerup', 6);
  assert.deepEqual(actions, ['throw']);
  actions.length = 0;
  find('throw').fire('pointerdown', 7);
  root.fire('pointercancel', 8);
  root.fire('pointerup', 7);
  find('throw').fire('pointerdown', 9);
  frame.me.capturedCellId = 'cell';
  ui.update(frame);
  root.fire('pointerup', 9);
  for (const name of ['drop', 'throw', 'stick', 'struggle']) assert.ok(find(name).hidden);
  frame.config.mode = 'survival';
  ui.update(frame);
  assert.equal(find('struggle').hidden, false);
  find('struggle').fire('pointerdown');
  assert.deepEqual(actions, ['throw', 'struggle']);
});

it('toggles utilities and sends each ping once', () => {
  const { find, ui, frame, actions } = setup();
  find('crouch').fire('pointerdown');
  find('flashlight').fire('pointerdown');
  ui.update(frame);
  assert.equal(find('crouch').getAttribute('aria-pressed'), 'true');
  assert.equal(find('flashlight').getAttribute('aria-pressed'), 'false');
  const pings = ['ping_danger', 'ping_dada', 'ping_help', 'ping_item'];
  for (const ping of pings) {
    find('ping').fire('pointerdown');
    assert.equal(find('ping').getAttribute('aria-expanded'), 'true');
    find(ping).fire('pointerdown');
    assert.equal(find('ping').getAttribute('aria-expanded'), 'false');
  }
  assert.deepEqual(actions, pings);
});
