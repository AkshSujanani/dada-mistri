import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { it, vi } from 'vitest';
import { NoiseMeterController } from '../src/audio/NoiseMeterController.js';
import { GameHUD, type HudFrame } from '../src/ui/GameHUD.js';
import { player, roomState } from './helpers.js';

it('guards coarse portrait screens outside the routed UI and reserves landscape safe areas', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /id="ui"><\/div>\s*<aside id="rotate"[^]*Rotate to landscape to enter the castle/);
  assert.match(css, /@media \(orientation: portrait\) and \(any-pointer: coarse\)\s*{\s*#rotate\s*{[^}]*pointer-events: auto/);
  for (const side of ['top', 'right', 'bottom', 'left']) assert.ok(css.includes('env(safe-area-inset-' + side));
  assert.match(css, /\.top-right\s*{[^}]*bottom: auto/);
  assert.match(css, /\.legend\s*{[^}]*grid-row: 1 \/ 4/);
  assert.match(css, /button, input, summary\s*{[^}]*min-height: 2\.75rem/);
});

// Track the real HUD's DOM writes and listeners without a browser dependency.
class ElementStub {
  attributes = new Map<string, string>();
  children: Array<ElementStub | string> = [];
  hidden = false;
  disabled = false;
  dataset = {};
  style = {};
  classList = { toggle() {} };
  writes = 0;
  click = () => {};
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key); }
  addEventListener(key: string, handler: () => void) { if (key === 'click') this.click = handler; }
  append(...children: ElementStub[]) { this.children.push(...children); }
  replaceChildren(...children: ElementStub[]) { this.writes++; this.children = children; }
}

it('keeps touch controls live and skips unchanged panels and silent ring writes', () => {
  const nodes: ElementStub[] = [];
  vi.stubGlobal('document', { createElement() {
    const node = new ElementStub();
    nodes.push(node);
    return node;
  } });
  try {
    const find = (name: string) => nodes.find((node) => node.getAttribute('class') === name)!;
    const actions: Array<number | string> = [];
    const hud = new GameHUD(document.createElement('div'), () => {}, {
      onToggleVoice: () => actions.push('voice'),
      onSpectatorCycle: (step) => actions.push(step),
      onSpectatorToggleCams: () => actions.push('cams'),
    });
    const frame: HudFrame = {
      state: roomState(), me: player(), storey: 1, dada: null, bridgeProgress: 0, serverNowMs: 0, isTouch: true,
      prompts: [{ key: 'E', label: 'Take', isPossible: true, action: 'pickup', targetId: 'brick' }],
      throwPower: 0, hasCrossed: false, needsClick: false, spectator: null, pingMs: 30,
      voice: { isEnabled: true, isMuted: false, hasMicrophone: true, rms: 0 },
    };
    const meter = new NoiseMeterController();
    const draw = () => hud.update(frame, meter, () => null, 0);
    draw();
    assert.equal(find('crosshair').hidden, false);
    assert.equal(find('top-right').disabled, false);
    find('top-right').click();
    const ring = find('meter').children[0] as ElementStub;
    Object.freeze(ring.style);
    frame.state = roomState();
    frame.prompts = structuredClone(frame.prompts);
    draw();
    assert.equal(find('tracker').writes, 1);
    assert.equal(find('prompts').writes, 1);
    frame.bridgeProgress = 1;
    frame.prompts.length = 0;
    frame.needsClick = true;
    draw();
    assert.equal(find('crosshair').hidden, true);
    assert.equal(find('tracker').writes, 2);
    assert.equal(find('prompts').children.length, 0);
    frame.me = null;
    frame.spectator = { mode: 'pov', label: 'Asha' };
    draw();
    draw();
    assert.equal(find('occupancy').writes, 1);
    for (const label of ['Prev', 'Next', 'Castle Cams']) nodes.find((node) => node.children.includes(label))!.click();
    assert.deepEqual(actions, ['voice', -1, 1, 'cams']);
  } finally {
    vi.unstubAllGlobals();
  }
});
