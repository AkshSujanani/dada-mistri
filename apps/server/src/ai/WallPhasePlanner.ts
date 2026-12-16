import {
  findPath, isValidWallPhaseTarget, storeyFloorY, wallPhaseLinksFrom,
  type CastleData, type CastleWallPhaseLink, type NavGraph, type NavPath, type Vec3,
} from '@dada-mistri/shared';
import { clampInside } from '../util/geometry.js';

/** Metres from the room's edge at which Dada Mistri stands before and after going through a wall. */
const ENTRY_INSET = 0.5;
const EXIT_INSET = 0.9;

export interface PhaseRoute {
  link: CastleWallPhaseLink;
  entry: Vec3;
  exit: Vec3;
  /** True when entry and exit are not two sides of the same wall. */
  isRelocation: boolean;
}

/**
 * Chooses routes for Dada Mistri. Tunnels are never part of one: they are not nodes of the `dada`
 * graph, and wall-phase links that touch a tunnel are dropped (INV-05).
 */
export class WallPhasePlanner {
  private source: NavGraph | null = null;
  private walkingGraph: NavGraph = new Map();

  constructor(private readonly castle: CastleData) {}

  /** The direct way through the wall between two neighbouring rooms, if there is one. */
  findLink(fromRoomId: string, toRoomId: string): CastleWallPhaseLink | null {
    return wallPhaseLinksFrom(this.castle, fromRoomId).find((link) => link.toRoomId === toRoomId) ?? null;
  }

  /** Where to enter and leave the wall. Null when the link would end anywhere but in a room. */
  route(link: CastleWallPhaseLink): PhaseRoute | null {
    const from = this.castle.rooms.find(({ id }) => id === link.fromRoomId);
    const to = this.castle.rooms.find(({ id }) => id === link.toRoomId);
    if (!from || !to || !isValidWallPhaseTarget(this.castle, link.toRoomId)) return null;
    const marker = { x: link.position[0], z: link.position[2] };
    const entry = clampInside(from.aabb, marker, ENTRY_INSET);
    const exit = clampInside(to.aabb, marker, EXIT_INSET);
    return {
      link,
      entry: [entry.x, storeyFloorY(from.storey), entry.z],
      exit: [exit.x, storeyFloorY(to.storey), exit.z],
      isRelocation: false,
    };
  }

  /** A way into a room that cannot be reached on foot: in here, out of one of that room's walls. */
  relocation(toRoomId: string, from: Vec3): PhaseRoute | null {
    const link = this.castle.wallPhaseLinks.find((candidate) => candidate.toRoomId === toRoomId);
    const route = link && this.route(link);
    return route ? { ...route, entry: from, isRelocation: true } : null;
  }

  /** Shortest route between rooms, through walls only when `allowPhase` is set. */
  findRoute(graph: NavGraph, fromRoomId: string, toRoomId: string, allowPhase: boolean): NavPath | null {
    if (!isValidWallPhaseTarget(this.castle, toRoomId)) return null;
    return findPath(allowPhase ? graph : this.withoutPhasing(graph), fromRoomId, toRoomId)
      // The vault has no open doorway until both faucet doors are unlocked.
      ?? findPath(graph, fromRoomId, toRoomId);
  }

  private withoutPhasing(graph: NavGraph): NavGraph {
    if (this.source !== graph) {
      this.source = graph;
      this.walkingGraph = new Map([...graph].map(([id, node]) =>
        [id, { ...node, edges: node.edges.filter(({ kind }) => kind !== 'wall_phase') }]));
    }
    return this.walkingGraph;
  }
}
