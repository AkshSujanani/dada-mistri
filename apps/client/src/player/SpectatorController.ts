import {
  CASTLE_DATA, STOREYS, aabbCenter, storeyFloorY, storeyFromY,
  type CastleData, type DadaMistriState, type PlayerState, type Storey, type Vec3,
} from '@dada-mistri/shared';
import { damp, hasLineOfSight, lerp, lerpAngle, type Point3 } from '../util/math.js';
import { EYE_HEIGHT } from './LocalPlayerController.js';

export interface CameraView { eye: Point3; yaw: number; pitch: number; storey: Storey }
export interface CastleCam extends CameraView { id: string; label: string }

const lookAt = (id: string, label: string, storey: Storey, eye: Vec3, target: Vec3): CastleCam => {
  const [dx, dy, dz] = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  return {
    id, label, storey, eye: { x: eye[0], y: eye[1], z: eye[2] },
    yaw: Math.atan2(dx, dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)),
  };
};

/** Fixed surveillance angles on the bridge, the vault doors, the stairs and the tunnel mouths. */
export function buildCastleCams(castle: CastleData): CastleCam[] {
  const cams: CastleCam[] = [];
  const site = aabbCenter(castle.bridgeSite.aabb);
  cams.push(lookAt('cam_bridge', 'Bridge chasm', 1, [site[0] + 5, 3.2, castle.bridgeSite.aabb.min[2] - 5.5], [site[0], 0, site[2]]));
  for (const door of castle.doors) {
    const [x, , z] = aabbCenter(door.aabb);
    const label = door.doorId === 'door_1' ? 'Outer vault door' : 'Inner vault door';
    cams.push(lookAt(`cam_${door.id}`, label, 1, [x - 3.2, 3.2, z - 3.2], [x, 1.2, z]));
  }
  for (const storey of STOREYS) {
    const shafts = castle.stairShafts.filter(({ landings }) => landings.some((landing) => landing.storey === storey));
    if (shafts.length === 0) continue;
    const y = storeyFloorY(storey);
    const xs = shafts.map(({ pivot }) => pivot[0]);
    // The camera hangs on the south side of the hall, looking back at the shafts in the middle of it.
    const middle = xs.reduce((best, x) => (Math.abs(x) < Math.abs(best) ? x : best));
    const target: Vec3 = [middle, y + 1, -5];
    // Partitions differ between storeys, so take the first spot from which the stairs are in sight.
    const walls = castle.walls.filter((wall) => wall.storey === storey).map(({ aabb }) => aabb);
    const spots = [4, -4, 3, -3, 0].flatMap((dx) => [0.8, -0.2, -11.5].map((z): Vec3 => [middle + dx, y + 3.3, z]));
    cams.push(lookAt(`cam_stairs_${storey}`, `Stairs, storey ${storey}`, storey, spots.find((spot) => hasLineOfSight(spot, target, walls)) ?? spots[0]!, target));
  }
  for (const { id, storey, aabb } of castle.tunnels) {
    const [x, , z] = aabbCenter(aabb);
    cams.push(lookAt(`cam_${id}`, `Crawlway, storey ${storey}`, storey, [aabb.max[0] + 2.6, aabb.min[1] + 2.8, z - 2.4], [x, aabb.min[1] + 0.4, z]));
  }
  return cams;
}

export interface StoreyOccupancy { storey: Storey; players: PlayerState[]; hasDada: boolean }

/** Who is on which storey, top floor first. */
export function storeyOccupancy(players: readonly PlayerState[], dada: DadaMistriState | null): StoreyOccupancy[] {
  return [...STOREYS].reverse().map((storey) => ({
    storey, hasDada: dada?.storey === storey,
    players: players.filter((player) => player.role === 'player' && player.storey === storey),
  }));
}

/** Camera of a lobby spectator or an eliminated player: survivors' eyes or castle cams. */
export class SpectatorController {
  readonly cams: CastleCam[];
  mode: 'pov' | 'cams' = 'pov';
  private targetId: string | null = null;
  private camIndex = 0;
  private shown: CameraView | null = null;

  constructor(castle: CastleData = CASTLE_DATA) {
    this.cams = buildCastleCams(castle);
  }

  /** The survivor whose eyes are shown, so that their own body can be hidden. */
  get followedId(): string | null {
    return this.mode === 'pov' ? this.targetId : null;
  }

  reset(): void {
    this.mode = 'pov';
    this.targetId = null;
    this.shown = null;
  }

  toggleCams(): void {
    this.mode = this.mode === 'pov' ? 'cams' : 'pov';
    this.shown = null;
  }

  cycle(step: 1 | -1, players: readonly PlayerState[]): void {
    this.shown = null;
    if (this.mode === 'cams') {
      this.camIndex = (this.camIndex + step + this.cams.length) % this.cams.length;
      return;
    }
    const alive = players.filter(({ role }) => role === 'player');
    const index = alive.findIndex(({ id }) => id === this.targetId);
    this.targetId = alive[(index + step + alive.length) % Math.max(alive.length, 1)]?.id ?? null;
  }

  /** Returns what to show, falling back to the castle cams when nobody is left to follow. */
  update(players: readonly PlayerState[], dtSeconds: number): CameraView & { label: string } {
    const alive = players.filter(({ role }) => role === 'player');
    if (this.mode === 'pov') {
      const target = alive.find(({ id }) => id === this.targetId) ?? alive[0];
      if (target) {
        if (target.id !== this.targetId) this.shown = null;
        this.targetId = target.id;
        return { ...this.follow(target, dtSeconds), label: target.name };
      }
    }
    const cam = this.cams[this.camIndex]!;
    // A slow pan, so that a still picture does not look frozen.
    return { ...cam, yaw: cam.yaw + Math.sin(performance.now() / 4000) * 0.12 };
  }

  private follow(target: PlayerState, dtSeconds: number): CameraView {
    const eyeY = target.y + EYE_HEIGHT[target.posture];
    const previous = this.shown;
    const t = previous ? damp(18, dtSeconds) : 1;
    this.shown = {
      eye: { x: target.x, y: previous ? lerp(previous.eye.y, eyeY, t) : eyeY, z: target.z },
      yaw: previous ? lerpAngle(previous.yaw, target.yaw, t) : target.yaw,
      pitch: previous ? lerp(previous.pitch, target.pitch, t) : target.pitch,
      storey: storeyFromY(target.y),
    };
    return this.shown;
  }
}
