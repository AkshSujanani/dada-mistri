import {
  EYE_HEIGHT_CRAWL, EYE_HEIGHT_CROUCH, EYE_HEIGHT_STAND, PLAYER_CAPSULE, STOREY_HEIGHT, TICK_MS,
  movementBasis, storeyFloorY,
  type CastleProp, type ItemKind, type ItemRef, type Posture, type PropState, type Vec3,
} from '@dada-mistri/shared';
import { isFree, type Match, type MatchPlayer } from '../engine/Match.js';
import { canReachPoint } from '../engine/InputValidator.js';
import { STILL_SPEED } from '../engine/MovementSystem.js';
import { distance3, distanceXZ, segmentHitsAabb, type Point3 } from '../util/geometry.js';

export const SABOTAGE_KINDS = ['throw_brick', 'throw_bucket', 'throw_bottle', 'dust_pouch', 'sound_bait'] as const satisfies readonly ItemKind[];
type SabotageKind = (typeof SABOTAGE_KINDS)[number];

/** What each sabotage item does where it lands. */
const IMPACT: Readonly<Record<SabotageKind, { loudness: number; radius: number; blindMs: number; breaks: boolean }>> = {
  throw_brick: { loudness: 85, radius: 1.5, blindMs: 800, breaks: false },
  throw_bucket: { loudness: 95, radius: 1.5, blindMs: 800, breaks: false },
  throw_bottle: { loudness: 88, radius: 1.5, blindMs: 800, breaks: true },
  dust_pouch: { loudness: 50, radius: 2.5, blindMs: 4000, breaks: true },
  sound_bait: { loudness: 45, radius: 0, blindMs: 0, breaks: false },
};
const IMPACT_STAGGER_MS = 600;
const SPRINT_STUMBLE_MS = 400;
const BUMP_COOLDOWN_MS = 1500;
const GRAVITY = 9.81;
const MIN_THROW_SPEED = 6;
const EXTRA_THROW_SPEED = 10;
const KICK_SPEED = 7;
const KICK_FRICTION = 6;
const BAIT_LOUDNESS = 92;
const BAIT_RADIUS = 1;
const BAIT_ARM_MS = 2000;
/** Broken items come back somewhere else, so the castle never runs out of things to throw. */
const RESTOCK_MS = 30_000;
const EYE_HEIGHT: Readonly<Record<Posture, number>> = { stand: EYE_HEIGHT_STAND, crouch: EYE_HEIGHT_CROUCH, crawl: EYE_HEIGHT_CRAWL };

export const isSabotageKind = (kind: ItemKind): kind is SabotageKind => (SABOTAGE_KINDS as readonly ItemKind[]).includes(kind);

interface Projectile { item: ItemRef; kind: SabotageKind; throwerId: string; position: Vec3; velocity: Vec3; floorY: number }
interface Bait { item: ItemRef; ownerId: string; armedAtMs: number }
/** A kicked prop or loose item sliding across the floor. `body` is mutated in place. */
interface Slide { body: Point3; id: string; radius: number; kickerId: string; dirX: number; dirZ: number; speed: number; travelled: number }

/** Step 2 of the tick: bumps, kicks, throws, dust and armed sound baits. */
export class FurnitureManager {
  readonly props: PropState[];
  private readonly specs: Map<string, CastleProp>;
  private readonly bumpReadyAtMs = new Map<string, number>();
  private projectiles: Projectile[] = [];
  private slides: Slide[] = [];
  private readonly baits = new Map<string, Bait>();
  private restocks: Array<{ kind: ItemKind; atMs: number }> = [];

  constructor(private readonly match: Match) {
    this.specs = new Map(match.castle.props.map((prop) => [prop.id, prop]));
    this.props = match.castle.props.map(({ id, size, storey, position: [x, y, z] }) =>
      ({ id, size, storey, x, y, z, yaw: 0, toppled: false }));
  }

  get flyingItemCount(): number {
    return this.projectiles.length;
  }

  tick(): void {
    this.checkBumps();
    this.advanceSlides();
    this.advanceProjectiles();
    this.checkBaits();
    this.restock();
  }

  /** Throws the held sabotage item. Escape supplies and keys cannot be thrown. */
  throwHeldItem(player: MatchPlayer, direction: Point3, power: number): boolean {
    const item = player.state.heldItem;
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (!isFree(player) || !item || !isSabotageKind(item.kind) || !(length > 1e-6)) return false;
    player.state.heldItem = null;
    const speed = MIN_THROW_SPEED + Math.min(Math.max(power, 0), 1) * EXTRA_THROW_SPEED;
    const { x, y, z, posture, storey } = player.state;
    this.projectiles.push({
      item, kind: item.kind, throwerId: player.state.id,
      position: [x, y + EYE_HEIGHT[posture], z],
      velocity: [direction.x / length * speed, direction.y / length * speed, direction.z / length * speed],
      floorY: storeyFloorY(storey),
    });
    return true;
  }

  /** Sets a held sound bait on the floor. The next other player to come close sets it off. */
  armBait(player: MatchPlayer): boolean {
    const item = player.state.heldItem;
    if (item?.kind !== 'sound_bait') return false;
    this.match.dropHeldItem(player);
    this.baits.set(item.entityId, { item, ownerId: player.state.id, armedAtMs: this.match.nowMs + BAIT_ARM_MS });
    return true;
  }

  /** Kicks a small prop or a loose sabotage item away from the player, even with a full hand. */
  kick(player: MatchPlayer, targetId: string): boolean {
    const { match } = this;
    const prop = this.props.find(({ id, size }) => id === targetId && size === 'small');
    const item = match.items.get(targetId);
    const body = prop ?? (item && isSabotageKind(item.kind) ? item : null);
    if (!body || !canReachPoint(match, player, body)) return false;
    const [dirX, dirZ] = movementBasis(player.state.yaw).forward;
    if (prop) prop.toppled = true;
    this.slides = this.slides.filter(({ id }) => id !== targetId);
    this.slides.push({
      body, id: targetId, radius: prop ? this.specs.get(prop.id)!.radius : 0.15,
      kickerId: player.state.id, dirX, dirZ, speed: KICK_SPEED, travelled: 0,
    });
    match.noise.emit({ kind: 'kick_debris', at: body, sourceId: player.state.id });
    return true;
  }

  private checkBumps(): void {
    const { match } = this;
    for (const player of match.free()) {
      if (player.speed < STILL_SPEED || player.tunnelId !== null) continue;
      for (const prop of this.props) {
        if (prop.storey !== player.state.storey || Math.abs(prop.y - player.state.y) > 1) continue;
        const spec = this.specs.get(prop.id)!;
        if (distanceXZ(prop, player.state) > spec.radius + PLAYER_CAPSULE.stand.radius) continue;
        const cooldownKey = `${player.state.id}/${prop.id}`;
        if (match.nowMs < (this.bumpReadyAtMs.get(cooldownKey) ?? 0)) continue;

        const isSprinting = player.sprinting && player.state.posture === 'stand';
        const isCareful = player.state.posture !== 'stand';
        if (isCareful && prop.size === 'small') continue;
        this.bumpReadyAtMs.set(cooldownKey, match.nowMs + BUMP_COOLDOWN_MS);
        match.noise.emit({
          kind: 'furniture_bump', at: prop, sourceId: prop.id,
          loudness: spec.bumpLoudness * (isSprinting ? 1.3 : isCareful ? 0.4 : 1),
        });
        if (!isCareful) prop.toppled = true;
        if (isSprinting) player.staggerUntilMs = match.nowMs + SPRINT_STUMBLE_MS;
      }
    }
  }

  private advanceSlides(): void {
    const { match } = this;
    const dt = TICK_MS / 1000;
    this.slides = this.slides.filter((slide) => {
      const { body, dirX, dirZ, radius } = slide;
      if (!this.props.some((prop) => prop === body) && match.items.get(slide.id) !== body) return false; // Picked up.
      const step = slide.speed * dt;
      const reach = step + radius;
      const from: Vec3 = [body.x, body.y + 0.2, body.z];
      const to: Vec3 = [body.x + dirX * reach, body.y + 0.2, body.z + dirZ * reach];
      const hit = Math.min(...match.world.solids.map((box) => segmentHitsAabb(from, to, box) ?? Infinity));
      const moved = Math.min(step, Math.max(hit * reach - radius, 0));
      const { min, max } = match.world.bounds;
      body.x = Math.min(Math.max(body.x + dirX * moved, min[0] + radius), max[0] - radius);
      body.z = Math.min(Math.max(body.z + dirZ * moved, min[2] + radius), max[2] - radius);
      slide.travelled += moved;
      slide.speed -= KICK_FRICTION * dt;
      if (hit === Infinity && slide.speed > 0) return true;
      // It clatters once more where it comes to rest, away from whoever kicked it.
      if (slide.travelled > 1) match.noise.emit({ kind: 'kick_debris', at: body, sourceId: slide.kickerId });
      return false;
    });
  }

  private advanceProjectiles(): void {
    const { match } = this;
    const dt = TICK_MS / 1000;
    this.projectiles = this.projectiles.filter((projectile) => {
      const from = projectile.position;
      const [vx, speedY, vz] = projectile.velocity;
      let vy = speedY - GRAVITY * dt;
      let to: Vec3 = [from[0] + vx * dt, from[1] + vy * dt, from[2] + vz * dt];
      const ceiling = projectile.floorY + STOREY_HEIGHT - 0.1;
      if (to[1] > ceiling) {
        to = [to[0], ceiling, to[2]];
        vy = 0;
      }
      // Earliest surface along this step: a wall, a rival or the floor.
      let hit = Infinity;
      for (const box of match.opaque) hit = Math.min(hit, segmentHitsAabb(from, to, box) ?? Infinity);
      for (const rival of match.free()) {
        if (rival.state.id === projectile.throwerId) continue;
        const { radius, height } = PLAYER_CAPSULE[rival.state.posture];
        const { x, y, z } = rival.state;
        const body = { min: [x - radius, y, z - radius], max: [x + radius, y + height, z + radius] } as const;
        hit = Math.min(hit, segmentHitsAabb(from, to, body) ?? Infinity);
      }
      if (to[1] <= projectile.floorY) hit = Math.min(hit, Math.max((from[1] - projectile.floorY) / (from[1] - to[1]), 0));
      if (hit === Infinity) {
        projectile.position = to;
        projectile.velocity = [vx, vy, vz];
        return true;
      }
      // Stop just short of the surface, so the item does not end up inside a wall.
      const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
      const at = Math.max(hit - 0.15 / Math.max(length, 0.15), 0);
      this.land(projectile, {
        x: from[0] + (to[0] - from[0]) * at,
        y: Math.max(from[1] + (to[1] - from[1]) * at, projectile.floorY),
        z: from[2] + (to[2] - from[2]) * at,
      });
      return false;
    });
  }

  private land({ item, kind, throwerId }: Projectile, at: Point3): void {
    const { match } = this;
    const impact = IMPACT[kind];
    match.noise.emit({ kind: 'thrown_sabotage', at, loudness: impact.loudness, sourceId: throwerId });
    for (const rival of match.free()) {
      const { x, y, z } = rival.state;
      const chest = { x, y: Math.min(Math.max(at.y, y), y + PLAYER_CAPSULE[rival.state.posture].height), z };
      if (rival.state.id === throwerId || distance3(chest, at) > impact.radius) continue;
      rival.state.dustBlindUntilMs = Math.max(rival.state.dustBlindUntilMs, match.nowMs + impact.blindMs);
      rival.staggerUntilMs = Math.max(rival.staggerUntilMs, match.nowMs + IMPACT_STAGGER_MS);
    }
    if (impact.breaks) {
      this.consume(kind);
      return;
    }
    match.placeItem(item, at);
    if (kind === 'sound_bait') {
      this.baits.set(item.entityId, { item, ownerId: throwerId, armedAtMs: match.nowMs + BAIT_ARM_MS });
    }
  }

  private checkBaits(): void {
    const { match } = this;
    for (const [entityId, bait] of this.baits) {
      const item = match.items.get(entityId);
      if (!item) {
        this.baits.delete(entityId); // Somebody picked it up, which disarms it.
        continue;
      }
      if (match.nowMs < bait.armedAtMs) continue;
      const victim = match.free().find((player) =>
        player.state.id !== bait.ownerId && distance3(player.state, item) <= BAIT_RADIUS);
      if (!victim) continue;
      this.baits.delete(entityId);
      match.items.delete(entityId);
      match.noise.emit({ kind: 'thrown_sabotage', at: item, loudness: BAIT_LOUDNESS, sourceId: entityId });
      this.consume('sound_bait');
    }
  }

  private consume(kind: ItemKind): void {
    this.restocks.push({ kind, atMs: this.match.nowMs + RESTOCK_MS });
  }

  private restock(): void {
    const { match } = this;
    const due = this.restocks.filter(({ atMs }) => match.nowMs >= atMs);
    if (due.length === 0) return;
    this.restocks = this.restocks.filter((entry) => !due.includes(entry));
    const open = match.openStoreys();
    match.scatterItems(due.map(({ kind }) => kind), (spawn) => open.includes(spawn.storey));
  }
}
