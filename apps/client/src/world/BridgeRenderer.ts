import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Curve3 } from '@babylonjs/core/Maths/math.path.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateTube } from '@babylonjs/core/Meshes/Builders/tubeBuilder.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  CASTLE_DATA, aabbCenter, buildNavGraph, findPath, findRoomAt, storeyFloorY, storeyFromY,
  type BridgeSupplies, type CastleData, type DoorId, type FilteredRoomState, type StoreyPair, type Vec3,
} from '@dada-mistri/shared';
import type { StoreyCulling } from '../render/StoreyCulling.js';
import { clamp, distance3, type Point3 } from '../util/math.js';
import type { ModelInstance, ModelLibrary } from './ModelLibrary.js';

/** South lip of the chasm and half the span, from `assets-manifest.json`. */
const DECK_START_Z = 8.9;
const DECK_HALF_SPAN = 1.6;
const HOSE_RADIUS = 0.035;
const HOSE_REBUILD_DISTANCE = 0.6;
const DOORWAY_CLEARANCE = 0.5;
const SUPPLY_KINDS = ['bricks', 'cement', 'mason_tools'] as const;

/** The deck grows from the near side towards the exit. Null while there is nothing to show. */
export function deckPose(bridgeProgress: number): { scaleZ: number; z: number } | null {
  const p = clamp(bridgeProgress / 100, 0, 1);
  return p > 0 ? { scaleZ: p, z: DECK_START_Z + DECK_HALF_SPAN * p } : null;
}

/** Where the mixer stands: beside the chasm, on the side from which the players build. */
export function mixerPosition(castle: CastleData): Vec3 {
  const { min } = castle.bridgeSite.aabb;
  return [2.6, storeyFloorY(castle.bridgeSite.storey), min[2] - 0.7];
}

/** Floor points the hose runs along, through the doorways between the faucet and its free end. */
export function hoseRoute(castle: CastleData, end: Point3, stairConnections: ReadonlyMap<string, StoreyPair | null>): Vec3[] {
  return routeWithGraph(castle, end, buildNavGraph(castle, { agent: 'survivor_heavy_cargo', stairConnections, closedDoors: [] }));
}

function routeWithGraph(castle: CastleData, end: Point3, graph: ReturnType<typeof buildNavGraph>): Vec3[] {
  const [x, , z] = aabbCenter(castle.faucetSocket.aabb);
  const start: Vec3 = [x, castle.faucetSocket.aabb.min[1] + 0.55, z - 0.3];
  const finish: Vec3 = [end.x, end.y, end.z];
  const roomOf = ([px, py, pz]: Vec3): string | null => findRoomAt(castle, [px, storeyFloorY(storeyFromY(py)), pz])?.id ?? null;
  const [from, to] = [roomOf(start), roomOf(finish)];
  const path = from && to ? findPath(graph, from, to) : null;
  // Doorway points lie in the plane of the wall. Two in a row would lead along the inside of it, so
  // the hose steps clear of the wall on both sides of every doorway.
  const clearOf = (roomId: string, [px, py, pz]: Vec3): Vec3 => {
    const { min, max } = castle.rooms.find(({ id }) => id === roomId)!.aabb;
    return [clamp(px, min[0] + DOORWAY_CLEARANCE, max[0] - DOORWAY_CLEARANCE), py, clamp(pz, min[2] + DOORWAY_CLEARANCE, max[2] - DOORWAY_CLEARANCE)];
  };
  const middle = path?.edges.flatMap(({ kind, waypoints, to: next }, index): Vec3[] => (kind === 'doorway'
    ? waypoints.flatMap((point) => [clearOf(path.nodeIds[index]!, point), point, clearOf(next, point)]) : waypoints)) ?? [];
  return [start, [start[0], castle.faucetSocket.aabb.min[1], start[2] - 0.5], ...middle, finish];
}

/** The storey 1 finale: bridge deck, delivered supplies and the physical hose. */
export class BridgeRenderer {
  private readonly deck: ModelInstance;
  private readonly supplies: Record<keyof BridgeSupplies, ModelInstance>;
  private readonly coil: ModelInstance;
  private readonly hoseMaterial: PBRMaterial;
  private hose: Mesh | null = null;
  private hoseEnd: Point3 | null = null;
  private hoseState = '';
  private endRoom: string | null = null;
  private readonly connections = new Map<string, StoreyPair | null>();
  private doorMask = -1;
  private graph: ReturnType<typeof buildNavGraph> | null = null;
  private readonly mixerEnd: Point3;

  constructor(
    library: ModelLibrary, private readonly scene: Scene, private readonly culling: StoreyCulling,
    private readonly castle: CastleData = CASTLE_DATA,
  ) {
    const [mixerX, floorY, mixerZ] = mixerPosition(castle);
    this.mixerEnd = { x: mixerX - 0.7, y: floorY + 0.1, z: mixerZ };
    const place = (model: string, x: number, z: number, yaw: number): ModelInstance => {
      const instance = library.instantiate(model);
      instance.root.position.set(x, floorY, z);
      instance.root.rotation.y = yaw;
      return instance;
    };
    this.deck = place('bridge_deck', 0, DECK_START_Z, 0);
    this.supplies = {
      bricks: place('item_bricks', mixerX + 0.9, mixerZ, 0.3),
      cement: place('item_cement', mixerX + 1.7, mixerZ - 0.1, -0.2),
      mason_tools: place('item_mason_tools', mixerX, mixerZ, 0),
    };
    this.coil = place('item_hose', mixerX - 0.7, mixerZ, 0);
    this.hoseMaterial = new PBRMaterial('hose_line', scene);
    this.hoseMaterial.albedoColor = new Color3(0.09, 0.28, 0.19);
    this.hoseMaterial.roughness = 0.5;
    this.hoseMaterial.metallic = 0;
    this.hide();
  }

  hide(): void {
    this.deck.root.setEnabled(false);
    this.coil.root.setEnabled(false);
    for (const kind of SUPPLY_KINDS) this.supplies[kind].root.setEnabled(false);
    this.removeHose();
  }

  update(state: FilteredRoomState, bridgeProgress: number | null, holderPosition: (playerId: string) => Point3 | null): void {
    const { mode } = state;
    if (mode?.mode !== 'escape') {
      this.hide();
      return;
    }
    const isVisible = this.culling.isVisible(this.castle.bridgeSite.storey);
    const pose = deckPose(bridgeProgress ?? mode.bridgeProgress);
    this.deck.root.setEnabled(isVisible && pose !== null);
    if (pose) {
      this.deck.root.scaling.z = pose.scaleZ;
      this.deck.root.position.z = pose.z;
    }
    for (const kind of SUPPLY_KINDS) {
      this.supplies[kind].root.setEnabled(isVisible && mode.suppliesDelivered[kind] && mode.bridgeProgress < 100);
    }
    this.coil.root.setEnabled(isVisible && mode.hoseState === 'connected_to_bridge');
    this.updateHose(state, isVisible, holderPosition);
  }

  private updateHose(state: FilteredRoomState, isVisible: boolean, holderPosition: (playerId: string) => Point3 | null): void {
    if (state.mode?.mode !== 'escape' || state.mode.hoseState === 'unattached') {
      this.removeHose();
      return;
    }
    let end: Point3 | null;
    if (state.mode.hoseState === 'connected_to_bridge') {
      end = this.mixerEnd;
    } else {
      // The free end is in somebody's hand or lies where it was dropped.
      const holder = state.players.find(({ heldItem }) => heldItem?.kind === 'hose');
      const feet = holder && holderPosition(holder.id);
      const dropped = !feet && state.items.find(({ kind }) => kind === 'hose');
      end = feet ? { x: feet.x, y: feet.y + 0.8, z: feet.z } : dropped ? { x: dropped.x, y: dropped.y + 0.1, z: dropped.z } : this.hoseEnd;
    }
    if (!end) return;
    const { doors, hoseState } = state.mode;
    const mask = Number(doors.door_1.unlocked) + 2 * Number(doors.door_2.unlocked);
    let changed = this.doorMask !== mask || this.connections.size !== state.stairs.length;
    for (const { id, connection } of state.stairs) {
      const previous = this.connections.get(id);
      if (previous === undefined || previous?.[0] !== connection?.[0] || previous?.[1] !== connection?.[1]) {
        changed = true;
        break;
      }
    }
    if (changed || !this.graph) {
      this.connections.clear();
      for (const { id, connection } of state.stairs) this.connections.set(id, connection);
      const closedDoors: DoorId[] = [];
      if (!doors.door_1.unlocked) closedDoors.push('door_1');
      if (!doors.door_2.unlocked) closedDoors.push('door_2');
      this.graph = buildNavGraph(this.castle, { agent: 'survivor_heavy_cargo', stairConnections: this.connections, closedDoors });
      this.doorMask = mask;
    }
    const distance = this.hoseEnd ? distance3(end, this.hoseEnd) : Infinity;
    const room = distance === 0 ? this.endRoom
      : findRoomAt(this.castle, [end.x, storeyFloorY(storeyFromY(end.y)), end.z])?.id ?? null;
    if (!this.hose || changed || hoseState !== this.hoseState || room !== this.endRoom || distance > HOSE_REBUILD_DISTANCE) {
      this.removeHose();
      this.hoseEnd = end;
      this.endRoom = room;
      this.hoseState = hoseState;
      this.hose = this.createHose(end, this.graph);
    }
    this.hose.setEnabled(isVisible);
  }

  private createHose(end: Point3, graph: ReturnType<typeof buildNavGraph>): Mesh {
    const route = routeWithGraph(this.castle, end, graph);
    const points = route.map(([x, y, z], index) => new Vector3(x, index > 0 && index < route.length - 1 ? y + HOSE_RADIUS : y, z));
    const distinct = points.filter((point, index) => index === 0 || Vector3.Distance(point, points[index - 1]!) > 0.05);
    const path = distinct.length > 2 ? Curve3.CreateCatmullRomSpline(distinct, 10, false).getPoints() : distinct;
    for (const point of path) point.y = Math.max(point.y, HOSE_RADIUS); // The curve may dip below the floor.
    const hose = CreateTube('hose_line', { path, radius: HOSE_RADIUS, tessellation: 8 }, this.scene);
    hose.material = this.hoseMaterial;
    hose.isPickable = false;
    hose.receiveShadows = true;
    return hose;
  }

  private removeHose(): void {
    this.hose?.dispose();
    this.hose = null;
    this.hoseEnd = null;
    this.endRoom = null;
  }
}
