import type { ItemKind, Posture } from '../types/entities.js';

export interface CapsuleSize {
  radius: number;
  height: number;
}

/**
 * Survivor capsule per posture, in metres. The radius is the same for every posture so that
 * standing up next to a wall never pushes the player sideways.
 */
export const PLAYER_CAPSULE: Readonly<Record<Posture, CapsuleSize>> = {
  stand: { radius: 0.35, height: 1.8 },
  crouch: { radius: 0.35, height: 1.2 },
  crawl: { radius: 0.35, height: 0.65 },
};

/** Metres per second, except `heavyCargoMultiplier`, which scales whichever speed applies. */
export const MOVE_SPEED = {
  stand: 3.2,
  sprint: 5.2,
  crouch: 1.6,
  crawl: 1.1,
  heavyCargoMultiplier: 0.6,
} as const;

/** Tallest allowed `crawl_tunnel` volume, in metres (INV-05). */
export const CRAWL_TUNNEL_MAX_HEIGHT = 0.9;

/** Largest height difference a walking player follows up or down without falling. */
export const MAX_STEP_HEIGHT = 0.45;
export const FALL_SPEED = 6;
/** Longest time step the character controller integrates at once, in milliseconds. */
export const MAX_MOVE_DT_MS = 250;

/** Items that can never enter a crawl tunnel (INV-06). */
export const HEAVY_CARGO_KINDS = ['bricks', 'cement', 'hose'] as const satisfies readonly ItemKind[];
export type HeavyCargoKind = (typeof HEAVY_CARGO_KINDS)[number];

export function isHeavyCargoKind(kind: ItemKind): kind is HeavyCargoKind {
  return (HEAVY_CARGO_KINDS as readonly ItemKind[]).includes(kind);
}
