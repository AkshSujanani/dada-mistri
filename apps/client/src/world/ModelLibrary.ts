import '@babylonjs/loaders/glTF/2.0/glTFLoader.js';
import type { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { maxLightsFor } from '../render/SceneManager.js';
import { MODEL_NAMES, modelUrl } from '../util/assets.js';

// The GLBs embed the same images under different loader URLs. Babylon may rename
// them after the material slot, so use the authored material + channel as fallback.
const texturesByScene = new WeakMap<Scene, Map<string, BaseTexture>>();
const channels = { albedoTexture: 'albedo', metallicTexture: 'roughness', bumpTexture: 'normal' } as const;

export function prepareMaterials(container: AssetContainer, scene: Scene): void {
  let shared = texturesByScene.get(scene);
  if (!shared) texturesByScene.set(scene, shared = new Map());
  const duplicates = new Set<BaseTexture>();
  for (const material of container.materials) {
    if (!(material instanceof PBRMaterial)) continue;
    material.maxSimultaneousLights = maxLightsFor(scene);
    for (const slot of Object.keys(channels) as Array<keyof typeof channels>) {
      const texture = material[slot];
      if (!texture) continue;
      const name = /^(rusted_iron|wood_scaffolding|stone_masonry)_(albedo|roughness|normal)$/.test(texture.name)
        ? texture.name : `${material.name}_${channels[slot]}`;
      if (!/^(rusted_iron|wood_scaffolding|stone_masonry)_/.test(name)) continue;
      const existing = shared.get(name);
      if (!existing) {
        shared.set(name, texture);
        // The scene owns the shared copy even if the first model stays in its container.
        const index = container.textures.indexOf(texture);
        if (index >= 0) container.textures.splice(index, 1);
        if (!scene.textures.includes(texture)) scene.addTexture(texture);
      } else if (existing !== texture) {
        material[slot] = existing;
        duplicates.add(texture);
      }
    }
  }
  for (const duplicate of duplicates) {
    if (container.materials.some((material) => material.hasTexture(duplicate))) continue;
    const index = container.textures.indexOf(duplicate);
    if (index >= 0) container.textures.splice(index, 1);
    duplicate.dispose();
  }
}

/** One placed copy of a model. Move `root`; parts such as `arm_left` keep their own transforms. */
export interface ModelInstance {
  root: TransformNode;
  meshes: AbstractMesh[];
  part(name: string): TransformNode | null;
  dispose(): void;
}

/** Loads each .glb once and hands out copies that share its geometry. */
export class ModelLibrary {
  private readonly containers = new Map<string, AssetContainer>();

  constructor(private readonly scene: Scene) {}

  async load(onProgress: (done: number, total: number) => void = () => {}): Promise<void> {
    let done = 0;
    await Promise.all(MODEL_NAMES.map(async (name) => {
      const container = await LoadAssetContainerAsync(modelUrl(name), this.scene);
      prepareMaterials(container, this.scene);
      // InstancedMesh inherits this setting from its source.
      for (const mesh of container.meshes) mesh.receiveShadows = true;
      this.containers.set(name, container);
      done += 1;
      onProgress(done, MODEL_NAMES.length);
    }));
  }

  /** `ownMaterials` gives the copy its own materials, for instance to fade it. */
  instantiate(model: string, { ownMaterials = false, separateLighting = false } = {}): ModelInstance {
    const container = this.containers.get(model);
    if (!container) throw new Error(`The model ${model} was not loaded.`);
    const root = new TransformNode(`${model}_instance`, this.scene);
    // Character limbs are animated manually. First-person meshes need their own light list.
    const doNotInstantiate = ownMaterials || separateLighting || model === 'survivor' || model === 'dada_mistri'
      || container.animationGroups.length > 0 || container.skeletons.length > 0;
    const { rootNodes } = container.instantiateModelsToScene((name) => name, ownMaterials, { doNotInstantiate });
    for (const node of rootNodes) (node as TransformNode).parent = root;
    const meshes = root.getChildMeshes(false);
    for (const mesh of meshes) {
      mesh.isPickable = false;
      if (doNotInstantiate) mesh.receiveShadows = true;
    }
    const nodes = new Map(root.getDescendants(false).map((node) => [node.name, node as TransformNode]));
    return {
      root, meshes,
      part: (name) => nodes.get(name) ?? null,
      dispose: () => root.dispose(false, ownMaterials),
    };
  }
}
