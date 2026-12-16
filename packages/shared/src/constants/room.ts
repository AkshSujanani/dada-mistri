/** Active survivor seats (INV-01). */
export const MAX_PLAYERS = 7;
/** Dedicated pre-match spectator seats (INV-01). Eliminated players never consume these. */
export const MAX_SPECTATORS = 3;
export const MAX_LOBBY_SEATS = 10;

/** Authoritative simulation rate (INV-03). */
export const TICK_HZ = 20;
export const TICK_MS = 50;

/** A player holds at most one item (INV-02). */
export const MAX_INVENTORY_SLOTS = 1;

/** Camera heights above the feet, in metres. */
export const EYE_HEIGHT_STAND = 1.7;
export const EYE_HEIGHT_CROUCH = 1.1;
export const EYE_HEIGHT_CRAWL = 0.55;
