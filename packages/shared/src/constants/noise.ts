export type NoiseKind =
  | 'footstep'
  | 'furniture_bump'
  | 'thrown_sabotage'
  | 'kick_debris'
  | 'door_slam'
  | 'puzzle_alarm'
  | 'bridge_build'
  | 'cough'
  | 'voice';

/** Loudness is a 0-100 scale. These are the lower bounds of each tier in IDEA.md section 8. */
export const LOUDNESS_TIER = {
  silent: 0,
  low: 20,
  medium: 45,
  high: 70,
  very_high: 85,
} as const;
export type LoudnessTier = keyof typeof LOUDNESS_TIER;

export function loudnessTier(loudness: number): LoudnessTier {
  if (loudness >= LOUDNESS_TIER.very_high) return 'very_high';
  if (loudness >= LOUDNESS_TIER.high) return 'high';
  if (loudness >= LOUDNESS_TIER.medium) return 'medium';
  if (loudness >= LOUDNESS_TIER.low) return 'low';
  return 'silent';
}

/** Loudness at the source of a typical event of each kind, before movement or mode scaling. */
export const BASE_LOUDNESS: Readonly<Record<NoiseKind, number>> = {
  footstep: 20,
  furniture_bump: 45,
  thrown_sabotage: 85,
  kick_debris: 60,
  door_slam: 70,
  puzzle_alarm: 95,
  bridge_build: 75,
  cough: 65,
  voice: 40,
};

/** Loudness lost per metre travelled. Sharp metallic sounds carry furthest. */
export const LOUDNESS_DECAY_PER_METRE: Readonly<Record<NoiseKind, number>> = {
  footstep: 3,
  furniture_bump: 2.5,
  thrown_sabotage: 1.5,
  kick_debris: 2,
  door_slam: 2,
  puzzle_alarm: 1,
  bridge_build: 2,
  cough: 2.5,
  voice: 3,
};

/** Footstep loudness by gait. */
export const FOOTSTEP_LOUDNESS = {
  stand: 20,
  sprint: 45,
  crouch: 3,
  crawl: 8,
} as const;

/** Loudness of bumping into a prop, by prop size. */
export const PROP_BUMP_LOUDNESS = {
  small: 45,
  heavy: 75,
} as const;

/** Loudness of each `capture_struggle_tick` in Survival. */
export const CAPTURE_STRUGGLE_LOUDNESS = 80;

/** Loudness lost per wall between source and listener. */
export const WALL_ATTENUATION = 15;
/** Loudness lost per storey between source and listener. */
export const STOREY_ATTENUATION = 25;
