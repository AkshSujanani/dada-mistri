import '@babylonjs/core/Materials/Textures/baseTexture.polynomial.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator.js';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration.js';
import { RawCubeTexture } from '@babylonjs/core/Materials/Textures/rawCubeTexture.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Viewport } from '@babylonjs/core/Maths/math.viewport.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { CameraView } from '../player/SpectatorController.js';
import { clamp, type Point3 } from '../util/math.js';

/** Lights a material can react to: ambient, flashlight, Dada Mistri's glow and the sconces. */
export const MAX_LIGHTS = 6;
type Quality = 'auto' | 'low' | 'high';

export function isMobileDevice(): boolean {
  return typeof window !== 'undefined' &&
    (window.matchMedia?.('(pointer: coarse)').matches || window.navigator.maxTouchPoints > 0);
}

export function resolveQualityProfile(
  quality: Quality = 'auto', mobile = isMobileDevice(), dpr = 1,
) {
  const isLow = quality === 'low' || (quality === 'auto' && mobile);
  return {
    isLow, antialias: !isLow, hardwareScalingLevel: 1 / Math.min(dpr || 1, isLow ? 1 : 1.5),
    shadowSize: isLow ? 512 : 1024, pcf: !isLow, sconceCount: isLow ? 2 : 3,
    maxLights: isLow ? 5 : MAX_LIGHTS, fogPlanes: isLow ? 6 : 12,
  };
}

const profiles = new WeakMap<Scene, ReturnType<typeof resolveQualityProfile>>();
export const maxLightsFor = (scene: Scene): number => profiles.get(scene)?.maxLights ?? MAX_LIGHTS;

const SCONCE_RANGE = 11;
const FLASHLIGHT_RANGE = 22;
/** The flashlight is dimmed on surfaces closer than this, like eyes getting used to the glare. */
const FULL_BEAM_DISTANCE = 5;
const FOG_COLOR = new Color3(0.035, 0.04, 0.055);

/** Dim, slightly blue from above and warm from below, so that metal has something to reflect. */
function createEnvironment(scene: Scene): RawCubeTexture {
  const size = 32;
  const faces = Array.from({ length: 6 }, (_, face) => {
    const data = new Uint8Array(size * size * 4);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        // Faces are +X, -X, +Y, -Y, +Z, -Z.
        const up = face === 2 ? 1 : face === 3 ? 0 : 1 - row / (size - 1);
        const glow = face !== 2 && face !== 3 && Math.hypot(column - 16, row - 14) < 4 ? 90 : 0;
        data.set([34 + 30 * (1 - up) + glow, 34 + 18 * (1 - up) + glow * 0.6, 40 + 30 * up + glow * 0.25, 255], (row * size + column) * 4);
      }
    }
    return data;
  });
  const texture = new RawCubeTexture(
    scene, faces, size, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, true, false,
    Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
  );
  texture.name = 'castle_environment';
  return texture;
}

/** Engine, scene, camera and lights. */
export class SceneManager {
  readonly profile: ReturnType<typeof resolveQualityProfile>;
  private readonly target = Vector3.Zero();
  private readonly projected = Vector3.Zero();
  private readonly forward = Vector3.Zero();
  private readonly localForward = new Vector3(0, 0, -1);
  private readonly viewport = new Viewport(0, 0, 0, 0);
  private readonly nearest: Point3[] = [];
  private readonly distances: number[] = [];
  readonly engine: Engine;
  readonly scene: Scene;
  readonly camera: FreeCamera;
  readonly shadows: ShadowGenerator;
  /** 0 to 1, for dust in the eyes and stairs that make the lights flicker. */
  flashlightStrength = 1;
  sconceFlicker = 0;

  private readonly ambient: HemisphericLight;
  private readonly flashlight: SpotLight;
  private readonly spirit: PointLight;
  private readonly sconces: PointLight[];
  private sconcePoints: readonly Point3[] = [];
  private nextSconceUpdateMs = 0;
  private beam = 1;
  private lightsChanged = false;

  constructor(canvas: HTMLCanvasElement, { quality = 'auto' }: { quality?: Quality } = {}) {
    const profile = this.profile = resolveQualityProfile(quality, isMobileDevice(), window.devicePixelRatio);
    // Manage DPR ourselves so Babylon's resize handler cannot undo the cap.
    this.engine = new Engine(canvas, profile.antialias, { powerPreference: 'high-performance', stencil: false }, false);
    this.engine.setHardwareScalingLevel(profile.hardwareScalingLevel);
    this.scene = new Scene(this.engine);
    profiles.set(this.scene, profile);
    // castle-data.json and every .glb are right-handed. This must be set before anything is created.
    this.scene.useRightHandedSystem = true;
    this.scene.clearColor = new Color4(FOG_COLOR.r, FOG_COLOR.g, FOG_COLOR.b, 1);
    this.scene.skipPointerMovePicking = true;
    // `InteractionRaycaster` does the picking and `InputBindings` the input. Babylon would cancel pointer
    // events by default, and the browser then sends no mouse events for them.
    this.scene.skipPointerDownPicking = true;
    this.scene.preventDefaultOnPointerDown = false;
    this.scene.preventDefaultOnPointerUp = false;
    this.scene.fogMode = Scene.FOGMODE_EXP2;
    this.scene.fogDensity = 0.02;
    this.scene.fogColor = FOG_COLOR.clone();
    this.scene.environmentTexture = createEnvironment(this.scene);
    this.scene.environmentIntensity = 0.7;
    const image = this.scene.imageProcessingConfiguration;
    image.toneMappingEnabled = true;
    image.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    image.exposure = 1.5;
    image.contrast = 1.15;
    image.vignetteEnabled = true;
    image.vignetteWeight = 2.4;
    image.vignetteColor = new Color4(0, 0, 0, 1);

    this.camera = new FreeCamera('eyes', new Vector3(0, 1.7, 0), this.scene);
    this.camera.minZ = 0.04;
    this.camera.maxZ = 80;
    this.camera.fov = 1.2;

    this.ambient = new HemisphericLight('ambient', new Vector3(0, 1, 0), this.scene);
    this.ambient.intensity = 0.45;
    this.ambient.diffuse = new Color3(0.62, 0.7, 0.9);
    this.ambient.groundColor = new Color3(0.3, 0.22, 0.16);

    this.flashlight = new SpotLight('flashlight', Vector3.Zero(), new Vector3(0, 0, 1), 1.05, 12, this.scene);
    this.flashlight.diffuse = new Color3(1, 0.93, 0.78);
    this.flashlight.range = FLASHLIGHT_RANGE;
    this.flashlight.shadowMinZ = 0.2;
    this.flashlight.shadowMaxZ = FLASHLIGHT_RANGE;
    this.shadows = new ShadowGenerator(profile.shadowSize, this.flashlight);
    this.shadows.usePercentageCloserFiltering = profile.pcf;
    this.shadows.bias = 0.0006;
    this.shadows.normalBias = 0.01;

    this.spirit = new PointLight('spirit', Vector3.Zero(), this.scene);
    this.spirit.diffuse = new Color3(0.45, 0.85, 0.75);
    this.spirit.range = 7;
    this.spirit.intensity = 0;
    this.spirit.setEnabled(false);

    this.sconces = Array.from({ length: profile.sconceCount }, (_, index) => {
      const light = new PointLight(`sconce_${index}`, Vector3.Zero(), this.scene);
      light.diffuse = new Color3(1, 0.58, 0.25);
      light.range = SCONCE_RANGE;
      light.intensity = 0;
      light.setEnabled(false);
      return light;
    });

    const resize = (): void => this.engine.resize();
    const lost = (event: Event): void => event.preventDefault();
    const viewport = window.visualViewport;
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);
    viewport?.addEventListener('resize', resize);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', resize);
    this.engine.onDisposeObservable.addOnce(() => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      viewport?.removeEventListener('resize', resize);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', resize);
    });
  }

  setSconces(points: readonly Point3[]): void {
    this.sconcePoints = points;
  }

  addShadowCaster(mesh: AbstractMesh): void {
    this.shadows.addShadowCaster(mesh, false);
  }

  removeShadowCaster(mesh: AbstractMesh): void {
    this.shadows.removeShadowCaster(mesh, false);
  }

  /** For the item in the player's hand, which is so close to the flashlight that it would glare. */
  excludeFromFlashlight(mesh: AbstractMesh): void {
    this.flashlight.excludedMeshes.push(mesh);
    mesh.onDisposeObservable.addOnce(() => {
      const index = this.flashlight.excludedMeshes.indexOf(mesh);
      if (index >= 0) this.flashlight.excludedMeshes.splice(index, 1);
    });
  }

  private enableLight(light: PointLight | SpotLight, enabled: boolean): void {
    if (light.isEnabled() === enabled) return;
    light.setEnabled(enabled);
    this.lightsChanged = true;
  }

  /** `clearDistance` is how far the view is free ahead, in metres. */
  setView({ eye, yaw, pitch }: Omit<CameraView, 'storey'>, flashlightOn: boolean, clearDistance = FULL_BEAM_DISTANCE): void {
    const rightX = -Math.cos(yaw);
    const rightZ = Math.sin(yaw);
    const flat = Math.cos(pitch);
    const x = rightZ * flat, y = Math.sin(pitch), z = -rightX * flat;
    this.camera.position.set(eye.x, eye.y, eye.z);
    this.camera.setTarget(this.target.set(eye.x + x, eye.y + y, eye.z + z));
    // Held in the right hand, a little below the eyes, which is what makes its shadows visible.
    this.flashlight.position.set(eye.x + rightX * 0.22, eye.y - 0.18, eye.z + rightZ * 0.22);
    this.flashlight.direction.set(x, y, z);
    const strength = flashlightOn ? this.flashlightStrength : 0;
    const comfort = clamp(clearDistance / FULL_BEAM_DISTANCE, 0.08, 1) ** 1.8;
    this.beam += (comfort - this.beam) * 0.15;
    this.flashlight.intensity = 170 * strength * this.beam;
    this.enableLight(this.flashlight, strength > 0.01);
  }

  /** The ghost glows faintly. Null when he is not in the castle or on a storey that is not drawn. */
  setSpirit(at: Point3 | null, intensity = 1): void {
    this.spirit.intensity = at && intensity > 0 ? 8 * intensity : 0;
    this.enableLight(this.spirit, this.spirit.intensity > 0);
    if (at) this.spirit.position.set(at.x, at.y + 1.4, at.z);
  }

  /** Moves the few real lights to the sconces nearest to the camera and makes them flicker. */
  updateSconces(nowMs: number): void {
    const { position } = this.camera;
    if (nowMs >= this.nextSconceUpdateMs) {
      this.nextSconceUpdateMs = nowMs + 250;
      // Insert into the nearest two or three slots instead of sorting every flame.
      const count = this.sconces.length;
      this.nearest.length = 0;
      for (const point of this.sconcePoints) {
        if (Math.abs(point.y - position.y) >= 3.5) continue;
        const d = (point.x - position.x) ** 2 + (point.y - position.y) ** 2 + (point.z - position.z) ** 2;
        let i = this.nearest.length;
        while (i > 0 && d < this.distances[i - 1]!) {
          if (i < count) {
            this.nearest[i] = this.nearest[i - 1]!;
            this.distances[i] = this.distances[i - 1]!;
          }
          i--;
        }
        if (i < count) {
          this.nearest[i] = point;
          this.distances[i] = d;
        }
      }
      for (let i = 0; i < count; i++) {
        const light = this.sconces[i]!;
        const point = this.nearest[i];
        light.metadata = point ?? null;
        this.enableLight(light, Boolean(point));
        if (point) light.position.set(point.x, point.y + 0.1, point.z);
      }
    }
    for (let index = 0; index < this.sconces.length; index++) {
      const light = this.sconces[index]!;
      const wave = Math.sin(nowMs / 90 + index * 5) * Math.sin(nowMs / 230 + index);
      const panic = this.sconceFlicker > 0 && Math.sin(nowMs / 37 + index * 9) > 1 - 1.6 * this.sconceFlicker ? 0.15 : 1;
      light.intensity = light.metadata ? (16 + 2 * wave) * panic : 0;
    }
  }

  /** Screen position in CSS pixels, or null when the point is behind the camera. */
  project({ x, y, z }: Point3): { x: number; y: number } | null {
    const width = this.engine.getRenderWidth();
    const height = this.engine.getRenderHeight();
    this.camera.getDirectionToRef(this.localForward, this.forward);
    this.target.set(x, y, z).subtractInPlace(this.camera.position);
    if (Vector3.Dot(this.forward, this.target) <= 0) return null;
    this.camera.viewport.toGlobalToRef(width, height, this.viewport);
    const point = this.projected;
    Vector3.ProjectToRef(this.target.set(x, y, z), Matrix.IdentityReadOnly, this.scene.getTransformMatrix(), this.viewport, point);
    const scale = this.engine.getHardwareScalingLevel();
    return { x: point.x * scale, y: point.y * scale };
  }

  /** Also compile one representative of each castle material found only on culled floors. */
  async warmUp(): Promise<void> {
    const visible = new Set(this.scene.meshes.filter((mesh) => mesh.isEnabled() && mesh.isVisible).map((mesh) => mesh.material));
    const pending: Promise<unknown>[] = [this.scene.whenReadyAsync()];
    for (const mesh of this.scene.meshes) {
      const material = mesh.material;
      if (!mesh.isVisible || !material?.isFrozen || visible.has(material)) continue;
      visible.add(material);
      pending.push(material.forceCompilationAsync(mesh));
    }
    await Promise.all(pending);
  }

  render(): void {
    // Frozen shaders must reconsider their light defines when a light enters or leaves.
    if (this.lightsChanged) {
      for (const material of this.scene.materials) {
        if (material.isFrozen) material.markDirty();
      }
      this.lightsChanged = false;
    }
    this.scene.render();
  }
}
