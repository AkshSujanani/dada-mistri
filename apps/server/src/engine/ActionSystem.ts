import { findDoorways, storeyFloorY, type ClientToServerMessage, type Doorway } from '@dada-mistri/shared';
import type { InteractMessage, ModeController } from '../modes/ModeController.js';
import type { FurnitureManager } from '../world/FurnitureManager.js';
import { canReachFixture, canReachPoint, hasFreeHand } from './InputValidator.js';
import { isFree, isPlaying, type Match, type MatchPlayer } from './Match.js';

/** Messages that act on the world. They wait for the next tick so that ticks stay deterministic. */
export type ActionMessage = Extract<ClientToServerMessage, {
  type: 'interact_world' | 'throw_held_item' | 'puzzle_submit' | 'capture_struggle_tick' | 'voice_level';
}>;

const MAX_ACTIONS_PER_TICK = 8;
const DOORWAY_REACH = 2.5;
/** Quieter than this is a whisper and stays between the players. */
const WHISPER_RMS = 0.05;
const VOICE_INTERVAL_MS = 100;

export class ActionSystem {
  private readonly queues = new Map<string, ActionMessage[]>();
  private readonly voiceReadyAtMs = new Map<string, number>();
  private readonly doorways: Doorway[];

  constructor(
    private readonly match: Match, private readonly furniture: FurnitureManager, private readonly mode: ModeController,
  ) {
    this.doorways = findDoorways(match.castle);
  }

  enqueue(playerId: string, message: ActionMessage): void {
    const queue = this.queues.get(playerId) ?? [];
    if (queue.length < MAX_ACTIONS_PER_TICK) queue.push(message);
    this.queues.set(playerId, queue);
  }

  tick(): void {
    for (const [playerId, queue] of this.queues) {
      const player = this.match.players.get(playerId);
      for (const message of queue) {
        if (player && isPlaying(player)) this.perform(player, message);
      }
    }
    this.queues.clear();
  }

  private perform(player: MatchPlayer, message: ActionMessage): void {
    switch (message.type) {
      case 'voice_level':
        this.speak(player, message.rms);
        return;
      case 'capture_struggle_tick':
        this.mode.struggle(player);
        return;
      case 'puzzle_submit':
        this.mode.submitPuzzle(player, message);
        return;
      case 'throw_held_item':
        this.furniture.throwHeldItem(player, { x: message.dirX, y: message.dirY, z: message.dirZ }, message.power);
        return;
      case 'interact_world':
        // Sealed players can only struggle.
        if (isFree(player) && !this.mode.interact(player, message)) this.interact(player, message);
    }
  }

  private interact(player: MatchPlayer, { action, targetId }: InteractMessage): void {
    switch (action) {
      case 'pickup':
        this.pickUp(player, targetId);
        return;
      case 'drop':
        this.match.dropHeldItem(player);
        return;
      case 'use':
        if (player.state.heldItem?.entityId === targetId) this.furniture.armBait(player);
        return;
      case 'kick':
        this.furniture.kick(player, targetId);
        return;
      case 'slam':
        this.slam(player, targetId);
    }
  }

  private pickUp(player: MatchPlayer, targetId: string): void {
    const item = this.match.items.get(targetId);
    if (!item || !hasFreeHand(player) || !canReachPoint(this.match, player, item)) return;
    // INV-06: heavy cargo cannot be pulled into a tunnel either.
    if (item.isHeavyCargo && player.tunnelId !== null) return;
    this.match.items.delete(targetId);
    player.state.heldItem = { entityId: item.entityId, kind: item.kind, isHeavyCargo: item.isHeavyCargo };
  }

  /** Slams a tunnel hatch, an unlocked faucet door or the doorway next to the player. */
  private slam(player: MatchPlayer, targetId: string): void {
    const { match } = this;
    const { castle } = match;
    const { x, y, z, storey, id } = player.state;
    const fixture = castle.tunnels.find((tunnel) => tunnel.id === targetId)
      ?? castle.doors.find((door) => (door.id === targetId || door.doorId === targetId) && !match.closedDoors.has(door.doorId));
    const isNextToDoorway = this.doorways.some(({ position, doorId }) =>
      (doorId === null || !match.closedDoors.has(doorId)) && position[1] === storeyFloorY(storey)
      && Math.hypot(position[0] - x, position[1] - y, position[2] - z) <= DOORWAY_REACH);
    if (fixture ? !canReachFixture(match, player, fixture.aabb) : !isNextToDoorway) return;
    match.noise.emit({ kind: 'door_slam', at: player.state, sourceId: id });
  }

  private speak(player: MatchPlayer, rms: number): void {
    const { match } = this;
    const { id } = player.state;
    if (!match.config.proximityVoiceEnabled || rms < WHISPER_RMS) return;
    if (match.nowMs < (this.voiceReadyAtMs.get(id) ?? 0)) return;
    this.voiceReadyAtMs.set(id, match.nowMs + VOICE_INTERVAL_MS);
    match.noise.emit({ kind: 'voice', at: player.state, loudness: Math.min(25 + rms * 130, 90), sourceId: id });
  }
}
