import {
  FOOTSTEP_LOUDNESS, TICK_MS, stepCharacter,
  type CharacterStepResult, type CollisionWorld, type Vec3,
} from '@dada-mistri/shared';
import { distanceXZ, roomOfFeet } from '../util/geometry.js';
import { isPlaying, type Match, type MatchPlayer } from './Match.js';
import type { SanitizedInput } from './InputValidator.js';

/** Unspent time a client may catch up on after a network hiccup. */
const MAX_MOVE_BUDGET_MS = 300;
/** Share of the normal speed left while staggering. */
const STAGGER_FACTOR = 0.35;
const FOOTSTEP_INTERVAL_MS = 400;
const SPRINT_FOOTSTEP_INTERVAL_MS = 280;
/** Below this speed a player counts as standing still. */
export const STILL_SPEED = 0.1;

export interface PlatformSource {
  /** How far a shifting staircase carries this player during this tick, or null. */
  platformDelta(player: MatchPlayer): Vec3 | null;
}

/** Step 1 of the tick: runs queued inputs through the same controller the client predicts with. */
export class MovementSystem {
  constructor(private readonly match: Match, private readonly platforms: PlatformSource) {}

  tick(): void {
    for (const player of this.match.players.values()) {
      if (isPlaying(player)) this.movePlayer(player);
    }
  }

  private movePlayer(player: MatchPlayer): void {
    const { match } = this;
    const before = { x: player.state.x, z: player.state.z };
    const world = this.worldFor(player);
    let platformDelta = this.platforms.platformDelta(player) ?? undefined;
    const step = (input: Omit<SanitizedInput, 'seq'>): void => {
      const slowdown = match.nowMs < player.staggerUntilMs ? STAGGER_FACTOR : 1;
      this.apply(player, stepCharacter(player.state, {
        moveX: input.moveX * slowdown,
        moveZ: input.moveZ * slowdown,
        yaw: input.yaw, sprint: input.sprint, crouch: input.crouch,
        heldItem: player.state.heldItem,
        ...(platformDelta && { platformDelta }),
      }, input.dtMs, world));
      // The stairs carry the player once per tick, however many inputs arrived for it.
      if (platformDelta) platformDelta = [0, 0, 0];
    };

    player.moveBudgetMs = Math.min(player.moveBudgetMs + TICK_MS, MAX_MOVE_BUDGET_MS);
    let stepped = false;
    for (let input = player.inputs[0]; input && input.dtMs <= player.moveBudgetMs + 1e-6; input = player.inputs[0]) {
      player.inputs.shift();
      player.moveBudgetMs -= input.dtMs;
      player.state.yaw = input.yaw;
      player.state.pitch = input.pitch;
      player.state.lastAckInputSeq = input.seq;
      player.flashlight = input.flashlight;
      player.crouching = input.crouch;
      player.sprinting = input.sprint && (input.moveX !== 0 || input.moveZ !== 0);
      step(input);
      stepped = true;
    }
    if (!stepped) {
      // Nothing arrived: gravity and moving stairs still apply.
      step({
        dtMs: TICK_MS, moveX: 0, moveZ: 0, yaw: player.state.yaw, pitch: 0,
        sprint: false, crouch: player.crouching, flashlight: false,
      });
    }

    player.speed = distanceXZ(before, player.state) / (TICK_MS / 1000);
    player.roomId = roomOfFeet(match.castle, player.state)?.id ?? null;
    this.footstep(player);
  }

  /** A sealed player can shuffle about inside their cell and nowhere else. */
  private worldFor(player: MatchPlayer): CollisionWorld {
    const { world, castle } = this.match;
    const cell = castle.cells.find(({ id }) => id === player.state.capturedCellId);
    return cell ? { ...world, tunnels: [], ramps: [], bounds: cell.aabb } : world;
  }

  private apply(player: MatchPlayer, result: CharacterStepResult): void {
    const { x, y, z, posture, storey, tunnelId } = result;
    Object.assign(player.state, { x, y, z, posture, storey });
    player.tunnelId = tunnelId;
  }

  private footstep(player: MatchPlayer): void {
    const { match } = this;
    if (player.speed < STILL_SPEED || match.nowMs < player.nextFootstepAtMs) return;
    const { posture } = player.state;
    const isSprinting = posture === 'stand' && player.sprinting;
    player.nextFootstepAtMs = match.nowMs + (isSprinting ? SPRINT_FOOTSTEP_INTERVAL_MS : FOOTSTEP_INTERVAL_MS);
    match.noise.emit({
      kind: 'footstep', at: player.state, sourceId: player.state.id,
      loudness: FOOTSTEP_LOUDNESS[isSprinting ? 'sprint' : posture],
    });
  }
}
