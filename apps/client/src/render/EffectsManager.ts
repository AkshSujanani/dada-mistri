import '@babylonjs/core/Particles/particleSystemComponent.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem.js';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  CASTLE_DATA, STOREYS, storeyFloorY,
  type CastleData, type CastleWallPhaseLink, type DadaMistriState, type FilteredModeState, type Storey, type Vec3,
} from '@dada-mistri/shared';
import { assetUrl } from '../util/assets.js';
import { clamp, damp, lerp, type Point3 } from '../util/math.js';
import type { SceneManager } from './SceneManager.js';
import type { StoreyCulling } from './StoreyCulling.js';

export interface Trail { stop(): void }

/** More than half a wall, so that the dust shows on both of its faces. */
const WALL_DUST_DEPTH = 0.55;
const FOG_THRESHOLD = 0.005;
const CLEAR_FOG = { density: 0.02, color: [0.035, 0.04, 0.055] } as const;
const MORTAR_FOG = { density: 0.16, color: [0.36, 0.39, 0.31] } as const;

/** The wall-phase link he is using. The exact spot is where players should look for falling dust. */
export function telegraphLink(
  castle: Pick<CastleData, 'wallPhaseLinks'>, dada: Pick<DadaMistriState, 'phaseTelegraph'> | null,
): CastleWallPhaseLink | null {
  const telegraph = dada?.phaseTelegraph;
  if (!telegraph) return null;
  return castle.wallPhaseLinks.find(({ wallId, toRoomId }) => wallId === telegraph.wallId && toRoomId === telegraph.exitRoomId) ?? null;
}

/** How thick the mortar fog is on a storey: 0 clear, 1 locked. */
export function fogLevel(mode: FilteredModeState | null, storey: Storey): number {
  if (mode?.mode !== 'survival') return 0;
  return mode.lockedStoreys.includes(storey) ? 1 : mode.warningStorey === storey ? 0.25 : 0;
}

/** Dust, fog, trails and the dust-in-the-eyes overlay. Purely cosmetic. */
export class EffectsManager {
  private readonly dust: Texture;
  private readonly mist: Texture;
  private readonly seams = new Map<string, Map<string, {
    point: Point3; half: Vector3; front: Point3 | null; storey?: Storey;
  }>>();
  private readonly burst: ParticleSystem;
  private residualFog = false;
  private readonly wallDust: ParticleSystem;
  private readonly stairDust: ParticleSystem[];
  private readonly wisps: ParticleSystem;
  private readonly fogPlanes = new Map<Storey, Mesh[]>();
  private readonly fogMaterials = new Map<Storey, StandardMaterial>();
  private readonly scene: Scene;
  private fog = 0;
  private blindness = 0;

  constructor(
    private readonly manager: SceneManager, private readonly culling: StoreyCulling, private readonly overlay: HTMLElement,
    castle: CastleData = CASTLE_DATA,
  ) {
    this.scene = manager.scene;
    this.dust = new Texture(assetUrl('textures/lime_dust.png'), this.scene);
    this.mist = new Texture(assetUrl('textures/mortar_fog.png'), this.scene);
    this.dust.hasAlpha = true;
    this.mist.hasAlpha = true;
    overlay.style.backgroundImage = `url("${assetUrl('textures/lime_dust.png')}")`;

    const walls = new Map(castle.walls.map((wall) => [wall.id, wall.aabb]));
    const rooms = new Map(castle.rooms.map((room) => [room.id, room]));
    for (const { wallId, toRoomId, position: [x, y, z] } of castle.wallPhaseLinks) {
      const wall = walls.get(wallId);
      const alongX = !wall || wall.max[0] - wall.min[0] > wall.max[2] - wall.min[2];
      const half = alongX ? new Vector3(0.6, 1, WALL_DUST_DEPTH) : new Vector3(WALL_DUST_DEPTH, 1, 0.6);
      const room = rooms.get(toRoomId);
      const front = room ? {
        x: clamp(x, room.aabb.min[0] + 0.6, room.aabb.max[0] - 0.6), y: y - 1.4,
        z: clamp(z, room.aabb.min[2] + 0.6, room.aabb.max[2] - 0.6),
      } : null;
      let exits = this.seams.get(wallId);
      if (!exits) this.seams.set(wallId, exits = new Map());
      exits.set(toRoomId, { point: { x, y, z }, half, front, storey: room?.storey });
    }

    this.burst = this.particles('puff', this.dust, 280, {
      size: [0.2, 1.1], life: [0.4, 1.3], power: [0.6, 2.2], gravity: -0.6, color: new Color4(0.9, 0.87, 0.78, 0.6),
    });
    this.burst.direction1 = new Vector3(-1, 0.2, -1);
    this.burst.direction2 = new Vector3(1, 1.2, 1);
    this.burst.targetStopDuration = 0.5;
    this.wallDust = this.particles('wall_dust', this.dust, 600, {
      size: [0.35, 1.1], life: [0.8, 1.8], power: [0.1, 0.5], gravity: -1.3, color: new Color4(1, 0.97, 0.88, 1),
    });
    this.stairDust = castle.stairShafts.map(({ id }) => {
      const system = this.particles(`dust_${id}`, this.dust, 160, {
        size: [0.15, 0.7], life: [0.8, 2], power: [0.1, 0.4], gravity: -2.2, color: new Color4(0.95, 0.92, 0.82, 0.85),
      });
      system.minEmitBox = new Vector3(-0.9, 0, -3);
      system.maxEmitBox = new Vector3(0.9, 0.3, 3);
      return system;
    });
    this.wisps = this.particles('mortar_wisps', this.mist, 60, {
      size: [2, 4.5], life: [3, 6], power: [0.05, 0.25], gravity: 0.02, color: new Color4(0.75, 0.8, 0.66, 0.2),
    });
    this.wisps.minEmitBox = new Vector3(-6, -1.4, -6);
    this.wisps.maxEmitBox = new Vector3(6, 1.2, 6);
    this.createFogPlanes();
  }

  /** Dust pours from the seam before he steps through. Returns the spot for the scraping sound. */
  updateWallPhase(dada: DadaMistriState | null): Point3 | null {
    const phase = dada?.phaseTelegraph;
    const seam = phase && this.seams.get(phase.wallId)?.get(phase.exitRoomId);
    if (!seam || !phase) {
      this.emit(this.wallDust, 0);
      return null;
    }
    const { point, half, front, storey } = seam;
    this.wallDust.minEmitBox.set(-half.x, -half.y, -half.z);
    this.wallDust.maxEmitBox.copyFrom(half);
    (this.wallDust.emitter as Vector3).set(point.x, point.y + 0.3, point.z);
    this.emit(this.wallDust, dada?.aiState === 'wall_phase' ? 320 : 90 + 230 * phase.progress);
    if (storey) this.manager.setSpirit(this.culling.isVisible(storey) ? front : null, 0.4 + phase.progress);
    return point;
  }

  private emit(system: ParticleSystem, rate: number): void {
    if (system.emitRate === rate) return;
    if (rate === 0) system.stop();
    else if (system.emitRate === 0) system.start();
    system.emitRate = rate;
  }

  updateStairs(active: ReadonlyArray<{ position: Point3; isShifting: boolean }>): void {
    for (let i = 0; i < this.stairDust.length; i++) {
      const system = this.stairDust[i]!;
      const shaft = active[i];
      if (shaft) (system.emitter as Vector3).set(shaft.position.x, shaft.position.y, shaft.position.z);
      this.emit(system, !shaft ? 0 : shaft.isShifting ? 90 : 35);
    }
  }

  /** Something hit a surface or fell apart. */
  puff({ x, y, z }: Point3, strength: number): void {
    const system = this.burst;
    (system.emitter as Vector3).set(x, y + 0.15, z);
    system.maxSize = 0.9 * strength + 0.2;
    system.maxEmitPower = 2.2 * strength;
    system.manualEmitCount = Math.round(20 + 50 * strength);
    system.start();
  }

  /** Brass sparks behind a moving node. */
  createTrail(node: TransformNode): Trail {
    const system = this.particles('key_trail', this.dust.clone(), 220, {
      size: [0.05, 0.22], life: [0.5, 1.4], power: [0.05, 0.25], gravity: -0.25, color: new Color4(1, 0.74, 0.28, 0.9),
    });
    system.blendMode = ParticleSystem.BLENDMODE_ADD;
    system.emitter = node.position; // Shared reference, so it follows the node.
    this.emit(system, 130);
    return {
      stop: () => {
        system.emitter = node.position.clone();
        system.disposeOnStop = true;
        system.stop();
      },
    };
  }

  updateFog(mode: FilteredModeState | null, viewerStorey: Storey, eye: Point3, nowMs: number, dtSeconds: number): void {
    const active = mode?.mode === 'survival' && (mode.warningStorey != null || mode.lockedStoreys.length > 0);
    if (!active && !this.residualFog) return;
    const step = damp(1.5, dtSeconds);
    const target = fogLevel(mode, viewerStorey);
    this.fog = lerp(this.fog, target, step);
    if (!target && this.fog <= FOG_THRESHOLD) this.fog = 0;
    this.residualFog = this.fog > 0;
    this.scene.fogDensity = lerp(CLEAR_FOG.density, MORTAR_FOG.density, this.fog);
    const a = CLEAR_FOG.color, b = MORTAR_FOG.color;
    const color = this.scene.fogColor;
    color.set(lerp(a[0], b[0], this.fog), lerp(a[1], b[1], this.fog), lerp(a[2], b[2], this.fog));
    this.scene.clearColor.set(color.r, color.g, color.b, 1);
    (this.wisps.emitter as Vector3).set(eye.x, eye.y, eye.z);
    this.emit(this.wisps, this.fog > FOG_THRESHOLD ? 14 * this.fog : 0);

    for (const storey of STOREYS) {
      const material = this.fogMaterials.get(storey)!;
      const level = fogLevel(mode, storey);
      if (!level && !material.alpha) continue;
      material.alpha = lerp(material.alpha, level * 0.6, step);
      if (!level && material.alpha <= FOG_THRESHOLD) material.alpha = 0;
      if (material.alpha > 0) this.residualFog = true;
      const shown = material.alpha > FOG_THRESHOLD && this.culling.isVisible(storey);
      const planes = this.fogPlanes.get(storey)!;
      if (!shown && !planes[0]!.isEnabled()) continue;
      for (let index = 0; index < planes.length; index++) {
        const plane = planes[index]!;
        plane.setEnabled(shown);
        if (shown) plane.rotation.y = nowMs / (9000 + index * 1300) * (index % 2 === 0 ? 1 : -1);
      }
    }
  }

  /** Lime dust in the eyes: covers the screen and makes the flashlight stutter. */
  updateDustBlind(remainingMs: number, nowMs: number, dtSeconds: number): void {
    const target = clamp(remainingMs / 700, 0, 1);
    this.blindness = target > this.blindness ? target : lerp(this.blindness, target, damp(4, dtSeconds));
    this.overlay.style.opacity = this.blindness < 0.01 ? '0' : this.blindness.toFixed(3);
    const stutter = 0.35 + 0.3 * Math.sin(nowMs / 41) * Math.sin(nowMs / 97);
    this.manager.flashlightStrength = lerp(1, stutter, this.blindness);
  }

  reset(): void {
    this.emit(this.wallDust, 0);
    this.emit(this.wisps, 0);
    this.burst.stop();
    this.updateStairs([]);
    this.blindness = 0;
    this.overlay.style.opacity = '0';
    this.manager.flashlightStrength = 1;
  }

  private particles(name: string, texture: Texture, capacity: number, look: {
    size: [number, number]; life: [number, number]; power: [number, number]; gravity: number; color: Color4;
  }): ParticleSystem {
    const system = new ParticleSystem(name, capacity, this.scene);
    system.particleTexture = texture; // Only disposable trails need their own texture wrapper.
    system.emitter = Vector3.Zero();
    system.minEmitBox = new Vector3(-0.05, -0.05, -0.05);
    system.maxEmitBox = new Vector3(0.05, 0.05, 0.05);
    [system.minSize, system.maxSize] = look.size;
    [system.minLifeTime, system.maxLifeTime] = look.life;
    [system.minEmitPower, system.maxEmitPower] = look.power;
    system.minAngularSpeed = -0.8;
    system.maxAngularSpeed = 0.8;
    system.gravity = new Vector3(0, look.gravity, 0);
    system.direction1 = new Vector3(-0.5, -0.4, -0.5);
    system.direction2 = new Vector3(0.5, 0.4, 0.5);
    system.color1 = look.color;
    system.color2 = look.color.scale(0.8);
    system.colorDead = new Color4(look.color.r, look.color.g, look.color.b, 0);
    system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    system.emitRate = 0;
    return system;
  }

  private createFogPlanes(): void {
    for (const storey of STOREYS) {
      const material = new StandardMaterial(`fog_${storey}`, this.scene);
      material.diffuseTexture = this.mist;
      material.useAlphaFromDiffuseTexture = true;
      material.disableLighting = true;
      material.emissiveColor = new Color3(0.55, 0.6, 0.48);
      material.backFaceCulling = false;
      material.alpha = 0;
      this.fogMaterials.set(storey, material);
      const spots: Vec3[] = [-11, 0, 11].flatMap((x) => [-6, 7].flatMap((z): Vec3[] => [[x, 0.5, z], [x + 3, 1.15, z + 2]]));
      this.fogPlanes.set(storey, spots.filter((_, i) => this.manager.profile.fogPlanes === 12 || i % 2 === 0).map(([x, y, z], index) => {
        const plane = CreatePlane(`fog_${storey}_${index}`, { size: 17 }, this.scene);
        plane.rotation.x = Math.PI / 2;
        plane.position.set(x, storeyFloorY(storey) + y, z);
        plane.material = material;
        plane.isPickable = false;
        plane.setEnabled(false);
        return plane;
      }));
    }
  }
}
