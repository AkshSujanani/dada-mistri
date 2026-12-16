import type { Match, MatchPlayer } from '../engine/Match.js';
import { distance3, type Point3 } from '../util/geometry.js';

export const CAMP_WINDOW_MS = 20_000;
export const CAMP_RADIUS = 2.5;
const SAMPLE_MS = 1000;
/** Pause between coughs while somebody keeps camping. */
const COUGH_INTERVAL_MS = 5000;

interface Track { samples: Array<Point3 & { atMs: number }>; nextCoughAtMs: number }

/** Makes players cough when they stay within 2.5 m of one spot for 20 s. */
export class AntiCamp {
  private readonly tracks = new Map<string, Track>();

  constructor(private readonly match: Match) {}

  /** Call once per tick. `applies` decides who can be caught camping right now. */
  tick(applies: (player: MatchPlayer) => boolean): void {
    const { match } = this;
    for (const [id, player] of match.players) {
      if (!applies(player)) {
        this.tracks.delete(id);
        continue;
      }
      let track = this.tracks.get(id);
      if (!track) this.tracks.set(id, track = { samples: [], nextCoughAtMs: 0 });
      const { x, y, z } = player.state;
      const latest = track.samples.at(-1);
      if (latest && match.nowMs - latest.atMs < SAMPLE_MS) continue;
      track.samples.push({ x, y, z, atMs: match.nowMs });
      // Keep one sample that is at least a full window old.
      while (track.samples.length > 1 && match.nowMs - track.samples[1]!.atMs >= CAMP_WINDOW_MS) track.samples.shift();

      const [oldest] = track.samples;
      const isCamping = match.nowMs - oldest!.atMs >= CAMP_WINDOW_MS
        && track.samples.every((sample) => distance3(sample, player.state) < CAMP_RADIUS);
      if (!isCamping || match.nowMs < track.nextCoughAtMs) continue;
      track.nextCoughAtMs = match.nowMs + COUGH_INTERVAL_MS;
      match.noise.emit({ kind: 'cough', at: player.state, sourceId: id });
    }
  }
}
