import '@babylonjs/loaders/glTF/2.0/glTFLoader.js';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  CASTLE_DATA, STOREYS, aabbCenter, storeyFromY,
  type CastleData, type DoorId, type FilteredRoomState, type PropState, type Storey, type Vec3,
} from '@dada-mistri/shared';
import type { SceneManager } from '../render/SceneManager.js';
import type { StoreyCulling } from '../render/StoreyCulling.js';
import { CASTLE_VISUAL_URL } from '../util/assets.js';
import { damp, lerp, type Point3 } from '../util/math.js';
import { prepareMaterials, type ModelLibrary } from './ModelLibrary.js';

/** Zones that only exist as data. They are hidden, but their transforms stay readable. */
export const isZoneNode = (name: string): boolean => /^(room_|tunnel_|wall_phase_|bridge_site$)/.test(name);
/** Scenery that never moves, so it can be merged into a few large meshes. */
export const isStaticNode = (name: string): boolean => /^(col_wall_|vis_|cell_|faucet_socket$)/.test(name);

const DOOR_OPEN_ANGLE = -1.75;
const DOOR_SPEED = 2.2;

/** Flat spot on the wall beside a locked door, on the side from which players arrive. */
export function panelPlacement(castle: CastleData, doorId: DoorId): { position: Vec3; yaw: number } | null {
  const door = castle.doors.find((candidate) => candidate.doorId === doorId);
  if (!door) return null;
  const [, , z] = aabbCenter(door.aabb);
  const x = door.aabb.min[0] - 0.5;
  const y = door.aabb.min[1] + 1.4;
  const wall = castle.walls.find(({ aabb: { min, max } }) =>
    x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] - 0.3 && z <= max[2] + 0.3);
  // The panel faces +Z by default; visitors come from -Z.
  return { position: [x, y, (wall?.aabb ?? door.aabb).min[2] - 0.005], yaw: Math.PI };
}

/** Middle points of the flames, found by grouping the vertices of everything made of `fire`. */
function findFlames(meshes: readonly Mesh[]): Point3[] {
  const groups: Array<{ x: number; y: number; z: number; count: number }> = [];
  for (const mesh of meshes) {
    if (mesh.material?.name !== 'fire') continue;
    const positions = mesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
    const world = mesh.computeWorldMatrix(true);
    for (let index = 0; index + 2 < positions.length; index += 3) {
      const { x, y, z } = Vector3.TransformCoordinates(new Vector3(positions[index]!, positions[index + 1]!, positions[index + 2]!), world);
      const group = groups.find((other) =>
        Math.hypot(other.x / other.count - x, other.y / other.count - y, other.z / other.count - z) < 0.6);
      if (group) Object.assign(group, { x: group.x + x, y: group.y + y, z: group.z + z, count: group.count + 1 });
      else groups.push({ x, y, z, count: 1 });
    }
  }
  return groups.map(({ x, y, z, count }) => ({ x: x / count, y: y / count, z: z / count }));
}

/** `castle-visual.glb` in the scene, lined up with `castle-data.json` (INV-10). */
export class CastleLoader {
  readonly stairNodes = new Map<string, TransformNode>();
  private readonly nodes = new Map<string, TransformNode>();
  private readonly props = new Map<string, { node: TransformNode; base: Vector3; spec: Vec3; storey: Storey; tilt: number }>();
  private readonly doors = new Map<DoorId, { node: TransformNode; openness: number }>();

  private constructor(private readonly manager: SceneManager, private readonly culling: StoreyCulling, private readonly castle: CastleData) {}

  static async load(
    manager: SceneManager, culling: StoreyCulling, onProgress: (share: number) => void = () => {},
    castle: CastleData = CASTLE_DATA,
  ): Promise<CastleLoader> {
    const loader = new CastleLoader(manager, culling, castle);
    const container = await LoadAssetContainerAsync(CASTLE_VISUAL_URL, manager.scene, {
      onProgress: ({ loaded, total }) => onProgress(total > 0 ? loaded / total : 0),
    });
    prepareMaterials(container, manager.scene);
    container.addAllToScene();
    loader.organise(container.rootNodes as TransformNode[]);
    for (const material of container.materials) material.freeze();
    return loader;
  }

  /** The node of a castle element, also for hidden zones. */
  node(id: string): TransformNode | null {
    return this.nodes.get(id) ?? null;
  }

  mountPanels(library: ModelLibrary): void {
    for (const { doorId, storey } of this.castle.doors) {
      const place = panelPlacement(this.castle, doorId);
      if (!place) continue;
      const { root } = library.instantiate('puzzle_panel');
      root.position.set(...place.position);
      root.rotation.y = place.yaw;
      this.culling.add(root, storey);
    }
  }

  updateProps(props: readonly PropState[], dtSeconds: number): void {
    for (const { id, x, y, z, yaw, toppled, storey } of props) {
      const prop = this.props.get(id);
      if (!prop) continue;
      const { node, base, spec } = prop;
      // The origin of a model may differ from the middle of its collider, so only apply the movement.
      node.position.set(base.x + x - spec[0], base.y + y - spec[1], base.z + z - spec[2]);
      const target = toppled ? 1 : 0;
      prop.tilt = Math.abs(prop.tilt - target) < 0.005 ? target : lerp(prop.tilt, target, damp(9, dtSeconds));
      // Heavy furniture only gets knocked askew, small things fall over.
      const isSmall = id.startsWith('prop_small_');
      node.rotation.set(0, yaw + (isSmall ? 0 : prop.tilt * 0.12), isSmall ? prop.tilt * 1.45 : 0);
      if (isSmall) node.position.y += Math.sin(prop.tilt * Math.PI / 2) * 0.12;
      if (storey === prop.storey) continue;
      prop.storey = storey;
      this.culling.add(node, storey);
    }
  }

  updateDoors(state: FilteredRoomState, dtSeconds: number): void {
    for (const [doorId, door] of this.doors) {
      const isOpen = state.mode?.mode === 'escape' && state.mode.doors[doorId].unlocked;
      const step = DOOR_SPEED * dtSeconds * (isOpen ? 1 : -1);
      door.openness = Math.min(Math.max(door.openness + step, 0), 1);
      const eased = door.openness * door.openness * (3 - 2 * door.openness);
      door.node.rotation.y = eased * DOOR_OPEN_ANGLE;
    }
  }

  private organise(roots: readonly TransformNode[]): void {
    const statics = new Map<string, { storeys: Storey[]; meshes: Mesh[] }>();
    const all = roots.flatMap((root) => root.getDescendants(false)).filter((node): node is Mesh => node instanceof Mesh && node.getTotalVertices() > 0);
    this.manager.setSconces(findFlames(all));

    for (const node of roots.flatMap((root) => root.getChildren()) as TransformNode[]) {
      const { name } = node;
      this.nodes.set(name, node);
      // The loader stores rotations as quaternions, which would override `rotation`.
      node.rotation = node.rotationQuaternion?.toEulerAngles() ?? node.rotation;
      node.rotationQuaternion = null;
      node.computeWorldMatrix(true);
      const meshes = [node, ...node.getDescendants(false)].filter((part): part is Mesh => part instanceof Mesh && part.getTotalVertices() > 0);
      const tiny = this.manager.profile.isLow && name.startsWith('prop_small_');
      for (const mesh of meshes) {
        mesh.isPickable = false;
        mesh.receiveShadows = !tiny;
      }
      if (isZoneNode(name)) {
        for (const mesh of meshes) mesh.isVisible = false;
      } else if (isStaticNode(name)) {
        const storeys = this.storeysOf(node);
        for (const mesh of meshes) {
          const key = `${storeys.join()}|${mesh.material?.name ?? ''}`;
          const group = statics.get(key) ?? { storeys, meshes: [] };
          group.meshes.push(mesh);
          statics.set(key, group);
        }
      } else {
        if (!tiny) for (const mesh of meshes) this.manager.addShadowCaster(mesh);
        this.registerDynamic(node);
      }
    }
    for (const [key, { storeys, meshes }] of statics) this.mergeStatic(key, storeys, meshes);
    this.addSilhouettes();
  }

  /** The slab under a storey is also the ceiling of the one below. */
  private storeysOf(node: TransformNode): Storey[] {
    const match = /^(?:col_wall|vis_slab|cell)_(\d)/.exec(node.name);
    const storey = match ? Number(match[1]) as Storey : storeyFromY(node.getAbsolutePosition().y);
    return node.name.startsWith('vis_slab_') && storey > 1 ? [storey - 1 as Storey, storey] : [storey];
  }

  private registerDynamic(node: TransformNode): void {
    const { name } = node;
    const prop = this.castle.props.find(({ id }) => id === name);
    const door = this.castle.doors.find(({ id }) => id === name);
    if (prop) {
      this.props.set(name, { node, base: node.position.clone(), spec: prop.position, storey: prop.storey, tilt: 0 });
      this.culling.add(node, prop.storey);
    } else if (door) {
      this.doors.set(door.doorId, { node, openness: 0 });
      this.culling.add(node, door.storey);
    } else if (name.startsWith('stair_shaft_')) {
      this.stairNodes.set(name, node); // `StairAnimator` registers these, because their storeys change.
    } else {
      this.culling.add(node, storeyFromY(node.getAbsolutePosition().y));
    }
  }

  private mergeStatic(key: string, storeys: Storey[], meshes: Mesh[]): void {
    const { material } = meshes[0]!;
    const merged = meshes.length > 1 ? Mesh.MergeMeshes(meshes, true, true) : meshes[0]!;
    for (const mesh of merged ? [merged] : meshes) {
      if (merged && meshes.length > 1) {
        mesh.name = `static_${key}`;
        mesh.material = material;
      }
      mesh.isPickable = false;
      mesh.receiveShadows = true;
      mesh.freezeWorldMatrix();
      mesh.doNotSyncBoundingInfo = true;
      // Shared floor/ceiling slabs still receive the flashlight shadow.
      if (!this.manager.profile.isLow || storeys.length === 1) this.manager.addShadowCaster(mesh);
      this.culling.add(mesh, storeys);
    }
  }

  /** Distant storeys are a single dark block each, which closes off the view up and down the shafts. */
  private addSilhouettes(): void {
    const { scene } = this.manager;
    const material = new StandardMaterial('silhouette', scene);
    material.disableLighting = true;
    material.emissiveColor = new Color3(0.012, 0.013, 0.018);
    for (const storey of STOREYS) {
      const rooms = this.castle.rooms.filter((room) => room.storey === storey);
      const min = [0, 1, 2].map((axis) => Math.min(...rooms.map(({ aabb }) => aabb.min[axis]!)));
      const max = [0, 1, 2].map((axis) => Math.max(...rooms.map(({ aabb }) => aabb.max[axis]!)));
      const box = CreateBox(`silhouette_${storey}`, { width: max[0]! - min[0]!, height: max[1]! - min[1]!, depth: max[2]! - min[2]! }, scene);
      box.position.set((min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2);
      box.material = material;
      box.isPickable = false;
      box.freezeWorldMatrix();
      this.culling.addSilhouette(box, storey);
    }
  }
}
