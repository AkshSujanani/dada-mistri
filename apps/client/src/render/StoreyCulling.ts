import { STOREYS, type Storey } from '@dada-mistri/shared';

/** Anything that can be switched on and off. Babylon.js nodes fit this. */
export interface Cullable {
  setEnabled(enabled: boolean): void;
}

/** The storeys drawn in full detail: the active one and its direct neighbours. */
export function visibleStoreys(active: Storey): Storey[] {
  return STOREYS.filter((storey) => Math.abs(storey - active) <= 1);
}

/**
 * Keeps detailed meshes enabled only on the active storey and the ones next to it. Further storeys
 * show a cheap silhouette instead, if one is registered.
 */
export class StoreyCulling {
  /** The storeys each detailed node belongs to. Stairs span several. */
  private readonly detailed = new Map<Cullable, readonly Storey[]>();
  private readonly silhouettes = new Map<Cullable, Storey>();
  private active: Storey | null = null;

  get activeStorey(): Storey | null {
    return this.active;
  }

  isVisible(storey: Storey): boolean {
    return this.active === null || Math.abs(storey - this.active) <= 1;
  }

  /** Registers a node, or moves a registered one to other storeys. */
  add(node: Cullable, storeys: Storey | readonly Storey[]): void {
    const list = typeof storeys === 'number' ? [storeys] : storeys;
    this.detailed.set(node, list);
    node.setEnabled(list.some((storey) => this.isVisible(storey)));
  }

  addSilhouette(node: Cullable, storey: Storey): void {
    this.silhouettes.set(node, storey);
    node.setEnabled(!this.isVisible(storey));
  }

  remove(node: Cullable): void {
    this.detailed.delete(node);
    this.silhouettes.delete(node);
  }

  /** Does nothing when the storey did not change, so it can be called every frame. */
  update(active: Storey): boolean {
    if (active === this.active) return false;
    this.active = active;
    for (const [node, storeys] of this.detailed) node.setEnabled(storeys.some((storey) => this.isVisible(storey)));
    for (const [node, storey] of this.silhouettes) node.setEnabled(!this.isVisible(storey));
    return true;
  }
}
