import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  type DadaMistriState, type FilteredModeState, type ItemRef, type PlayerState, type Posture, type Storey, type WorldItemState,
} from '@dada-mistri/shared';
import type { SceneManager } from '../render/SceneManager.js';
import type { StoreyCulling } from '../render/StoreyCulling.js';
import { ITEM_ART } from '../util/assets.js';
import { clamp, damp, lerp, viewDirection, type Point3 } from '../util/math.js';
import type { ModelInstance, ModelLibrary } from './ModelLibrary.js';

/** How a posture bends the standing model: squashed, or lying on its front with the head forwards. */
const POSE: Readonly<Record<Posture, { height: number; lean: number; lift: number; back: number }>> = {
  stand: { height: 1, lean: 0, lift: 0, back: 0 },
  crouch: { height: 0.68, lean: 0.12, lift: 0, back: 0 },
  crawl: { height: 0.9, lean: 1.45, lift: 0.22, back: 0.85 },
};

const POSE_FIELDS = ['height', 'lean', 'lift', 'back'] as const;
const KEY_IDS = ['key_1', 'key_2'] as const;

/** A walking character made of separate, unrigged parts. */
class Character {
  readonly outer: TransformNode;
  storey: Storey | null = null;
  private lastX = NaN;
  private lastZ = NaN;
  private stride = 0;
  private speed = 0;
  private readonly pose = { ...POSE.stand };
  private held: { id: string; model: ModelInstance } | null = null;

  constructor(readonly model: ModelInstance, name: string, private readonly manager: SceneManager) {
    this.outer = new TransformNode(name, manager.scene);
    model.root.parent = this.outer;
    for (const mesh of model.meshes) manager.addShadowCaster(mesh);
    for (const limb of ['leg_left', 'leg_right', 'arm_left', 'arm_right']) {
      const part = model.part(limb);
      if (part) part.rotationQuaternion = null; // It would override `rotation`.
    }
  }

  update({ x, y, z }: Point3, yaw: number, posture: Posture, dtSeconds: number): void {
    const moved = Number.isNaN(this.lastX) ? 0 : Math.hypot(x - this.lastX, z - this.lastZ);
    this.lastX = x;
    this.lastZ = z;
    const speed = moved > 2 || dtSeconds <= 0 ? 0 : moved / dtSeconds;
    this.speed = lerp(this.speed, speed, damp(10, dtSeconds));
    this.stride += this.speed * dtSeconds * (posture === 'crawl' ? 5 : 3.2);
    const t = damp(10, dtSeconds);
    const goal = POSE[posture];
    for (const key of POSE_FIELDS) this.pose[key] = lerp(this.pose[key], goal[key], t);

    this.outer.position.set(x, y, z);
    this.outer.rotation.y = yaw;
    const { root } = this.model;
    root.scaling.y = this.pose.height;
    root.rotation.x = this.pose.lean;
    root.position.set(0, this.pose.lift, -this.pose.back);

    const swing = Math.sin(this.stride) * clamp(this.speed / 3, 0, 1) * 0.7;
    this.turn('leg_left', swing);
    this.turn('leg_right', -swing);
    this.turn('arm_left', -swing * 0.8);
    this.turn('arm_right', this.held ? -0.9 : swing * 0.8); // Holds the item out in front.
  }

  hold(item: ItemRef | null, library: ModelLibrary): void {
    if (item?.entityId === this.held?.id) return;
    this.held?.model.dispose();
    this.held = null;
    if (!item) return;
    const model = library.instantiate(ITEM_ART[item.kind].model);
    model.root.parent = this.model.root;
    model.root.position.set(-0.24, 0.95, 0.45); // The right hand is on the -X side.
    this.held = { id: item.entityId, model };
  }

  dispose(): void {
    for (const mesh of this.model.meshes) this.manager.removeShadowCaster(mesh);
    this.held?.model.dispose();
    this.model.dispose();
    this.outer.dispose();
  }

  private turn(part: string, angle: number): void {
    const node = this.model.part(part);
    if (node) node.rotation.x = angle;
  }
}

interface Loose { model: ModelInstance; storey: Storey }

/** Remote survivors, Dada Mistri, loose items, resting keys and the item in the player's own hand. */
export class EntityRenderer {
  private readonly present = new Set<string>();
  private readonly players = new Map<string, Character>();
  private readonly items = new Map<string, Loose>();
  private dada: Character | null = null;
  private inHand: { id: string; model: ModelInstance } | null = null;
  private bob = 0;

  constructor(private readonly library: ModelLibrary, private readonly manager: SceneManager, private readonly culling: StoreyCulling) {}

  updatePlayers(players: readonly PlayerState[], hiddenId: string | null, dtSeconds: number): void {
    const present = this.present;
    present.clear();
    for (const player of players) {
      if (player.role !== 'player' || player.id === hiddenId) continue;
      present.add(player.id);
      let character = this.players.get(player.id);
      if (!character) {
        character = new Character(this.library.instantiate('survivor'), `player_${player.id}`, this.manager);
        this.players.set(player.id, character);
      }
      this.placeOnStorey(character, player.storey);
      character.hold(player.heldItem, this.library);
      character.update(player, player.yaw, player.posture, dtSeconds);
    }
    for (const [id, character] of this.players) {
      if (present.has(id)) continue;
      this.culling.remove(character.outer);
      character.dispose();
      this.players.delete(id);
    }
  }

  updateDada(dada: DadaMistriState | null, dtSeconds: number): void {
    if (!dada) {
      this.dada?.outer.setEnabled(false);
      if (this.dada) this.culling.remove(this.dada.outer);
      if (this.dada) this.dada.storey = null;
      this.manager.setSpirit(null);
      return;
    }
    this.dada ??= new Character(this.library.instantiate('dada_mistri', { ownMaterials: true }), 'dada_mistri', this.manager);
    this.placeOnStorey(this.dada, dada.storey);
    this.dada.update(dada, dada.yaw, 'stand', dtSeconds);
    const opacity = dada.aiState === 'wall_phase' ? 0.4 : dada.aiState === 'wall_telegraph' ? 0.7 : 1;
    const fade = damp(6, dtSeconds);
    for (const mesh of this.dada.model.meshes) {
      if (mesh.visibility === opacity) continue;
      const next = lerp(mesh.visibility, opacity, fade);
      mesh.visibility = opacity === 1 && Math.abs(1 - next) < 0.01 ? 1 : next;
    }
    this.manager.setSpirit(this.culling.isVisible(dada.storey) ? dada : null, dada.aiState === 'chase' ? 1.6 : 1);
  }

  updateItems(items: readonly WorldItemState[], mode: FilteredModeState | null, nowMs: number): void {
    const present = this.present;
    present.clear();
    for (const item of items) {
      present.add(item.entityId);
      this.loose(item.entityId, ITEM_ART[item.kind].model, item.storey).root.position.set(item.x, item.y, item.z);
    }
    if (mode?.mode === 'escape') {
      for (const key of KEY_IDS) {
        const { id, status, position } = mode.keys[key];
        // Flying keys are only ever seen as glimpses, see KeyFlightRenderer.
        if (!position || (status !== 'hidden' && status !== 'dropped')) continue;
        present.add(id);
        const { root } = this.loose(id, ITEM_ART[id].model, position.storey);
        root.position.set(position.x, position.y + 0.5 + Math.sin(nowMs / 600) * 0.05, position.z);
        root.rotation.y = nowMs / 1100;
      }
    }
    for (const [id, { model }] of this.items) {
      if (present.has(id)) continue;
      this.culling.remove(model.root);
      model.dispose();
      this.items.delete(id);
    }
  }

  /** First-person view of the single inventory slot. Null while spectating. */
  updateInHand(item: ItemRef | null, eye: Point3, yaw: number, pitch: number, isMoving: boolean, throwPower: number, dtSeconds: number): void {
    if (item?.entityId !== this.inHand?.id) {
      this.inHand?.model.dispose();
      this.inHand = null;
      if (item) {
        const model = this.library.instantiate(ITEM_ART[item.kind].model, { separateLighting: true });
        this.inHand = { id: item.entityId, model };
        model.root.scaling.setAll(item.isHeavyCargo ? 0.7 : 0.8);
        for (const mesh of model.meshes) this.manager.excludeFromFlashlight(mesh);
      }
    }
    if (!this.inHand) return;
    this.bob += dtSeconds * (isMoving ? 9 : 1.5);
    const [fx, fy, fz] = viewDirection(yaw, pitch);
    const [ux, uy, uz] = viewDirection(yaw, pitch + Math.PI / 2);
    const [rx, rz] = [-Math.cos(yaw), Math.sin(yaw)];
    const forward = 0.72 - throwPower * 0.22;
    const down = 0.42 - Math.sin(this.bob) * 0.012;
    const { root } = this.inHand.model;
    root.position.set(
      eye.x + fx * forward + rx * 0.32 - ux * down,
      eye.y + fy * forward - uy * down,
      eye.z + fz * forward + rz * 0.32 - uz * down,
    );
    root.rotation.set(-pitch, yaw + 0.35, 0);
  }

  reset(): void {
    this.updatePlayers([], null, 0);
    this.updateDada(null, 0);
    this.updateItems([], null, 0);
    this.inHand?.model.dispose();
    this.inHand = null;
  }

  private placeOnStorey(character: Character, storey: Storey): void {
    if (character.storey === storey) return;
    character.storey = storey;
    this.culling.add(character.outer, storey);
  }

  private loose(id: string, modelName: string, storey: Storey): ModelInstance {
    let entry = this.items.get(id);
    if (!entry) {
      entry = { model: this.library.instantiate(modelName), storey };
      this.items.set(id, entry);
      this.culling.add(entry.model.root, storey);
    } else if (entry.storey !== storey) {
      entry.storey = storey;
      this.culling.add(entry.model.root, storey);
    }
    return entry.model;
  }
}
