import { STOREYS, type Storey } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { StoreyCulling, visibleStoreys } from '../src/render/StoreyCulling.js';

class Node {
  isEnabled = true;
  calls = 0;
  setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    this.calls += 1;
  }
}

function tower() {
  const culling = new StoreyCulling();
  const floors = new Map(STOREYS.map((storey) => [storey, { detail: new Node(), silhouette: new Node() }]));
  for (const [storey, { detail, silhouette }] of floors) {
    culling.add(detail, storey);
    culling.addSilhouette(silhouette, storey);
  }
  const shown = (kind: 'detail' | 'silhouette') => [...floors].filter(([, nodes]) => nodes[kind].isEnabled).map(([storey]) => storey);
  return { culling, floors, shown };
}

describe('StoreyCulling', () => {
  it.each<[Storey, Storey[]]>([[1, [1, 2]], [2, [1, 2, 3]], [3, [2, 3, 4]], [4, [3, 4, 5]], [5, [4, 5]]])(
    'on storey %i draws %j and shows silhouettes of the rest', (active, expected) => {
      const { culling, shown } = tower();
      culling.update(active);
      expect(visibleStoreys(active)).toEqual(expected);
      expect(shown('detail')).toEqual(expected);
      expect(shown('silhouette')).toEqual(STOREYS.filter((storey) => !expected.includes(storey)));
    });

  it('only touches nodes when the storey changes', () => {
    const { culling, floors } = tower();
    expect(culling.update(2)).toBe(true);
    const { calls } = floors.get(1)!.detail;
    expect(culling.update(2)).toBe(false);
    expect(floors.get(1)!.detail.calls).toBe(calls);
  });

  it('draws a node that spans storeys if any of them is near, and applies to late arrivals', () => {
    const { culling } = tower();
    culling.update(1);
    const stairs = new Node();
    const item = new Node();
    culling.add(stairs, [2, 3]);
    culling.add(item, 5);
    expect([stairs.isEnabled, item.isEnabled]).toEqual([true, false]);
    culling.add(stairs, [4, 5]); // The flight has shifted.
    culling.add(item, 1); // Somebody carried it down.
    expect([stairs.isEnabled, item.isEnabled]).toEqual([false, true]);
  });

  it('leaves removed nodes alone', () => {
    const { culling } = tower();
    const node = new Node();
    culling.add(node, 1);
    culling.remove(node);
    culling.update(5);
    expect(node.isEnabled).toBe(true);
  });
});
