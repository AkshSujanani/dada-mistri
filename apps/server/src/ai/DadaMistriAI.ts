import {
  LOUDNESS_TIER, MAX_STEP_HEIGHT, PLAYER_CAPSULE, TICK_MS, stairFlightEnds, storeyFloorY, storeyFromY,
  type Aabb, type CastleData, type CastleRoom, type DadaMistriState, type NoiseEvent, type Storey, type Vec3,
} from '@dada-mistri/shared';
import { isFree, isPlaying, type Match, type MatchPlayer } from '../engine/Match.js';
import { STILL_SPEED } from '../engine/MovementSystem.js';
import {
  angleBetween, clampInside, distance3, distanceXZ, hasLineOfSight, moveOutside, roomOfFeet, wayAround, yawTowards,
  type Point3, type PointXZ,
} from '../util/geometry.js';
import { isOnFlight } from '../world/ramps.js';
import { WallPhasePlanner, type PhaseRoute } from './WallPhasePlanner.js';

export const VISION_RANGE = 3;
export const VISION_HALF_ANGLE = (35 * Math.PI) / 180;
export const CONTACT_RANGE = 0.9;
export const CATCH_RANGE = 1;
export const TELEGRAPH_MS = [1500, 2500] as const;

/** Once he has seen somebody he keeps track of them this far, as long as no wall is in between. */
const CHASE_SIGHT_RANGE = 8;
/** How long he keeps running after losing sight. */
const CHASE_MEMORY_MS = 2500;
/** Metres per second. Between a survivor's walk (3.2) and sprint (5.2) when chasing. */
const SPEED = { patrol: 1.4, investigate: 2.6, chase: 3.8, wall_phase: 3 } as const;
/** Quieter than this and he does not notice. */
const HEARING_THRESHOLD = 8;
/** How quickly an old noise stops competing with new ones, per second. */
const INTEREST_DECAY = 5;
const PHASE_COOLDOWN_MS = 12_000;
/** A loud noise lets him go through the next wall this soon. */
const URGENT_PHASE_COOLDOWN_MS = 3000;
const SEARCH_MS = 3500;
const PATROL_PAUSE_MS = [1000, 3000] as const;
const REST_AFTER_CATCH_MS = 2500;
const EYE_HEIGHT = 1.6;
/** Room he leaves between himself and a crawl tunnel, whose mouths may stick out into a room (INV-05). */
export const TUNNEL_CLEARANCE = 0.4;

export interface AiModifiers {
  /** Scales how far he hears. */
  hearing: number;
  speed: number;
  /** Scales the pause between two walks through a wall. */
  phaseCooldown: number;
  /** Rooms he likes to patrol, on top of random ones. */
  patrolRoomIds: string[];
}

export interface CatchRules {
  aiModifiers(): AiModifiers;
  /** Whether touching this player counts. Sealed players are up to the mode. */
  canCatch(player: MatchPlayer): boolean;
  onPlayerCaught(player: MatchPlayer): void;
}

interface Goal { roomId: string; x: number; z: number }
interface Leg {
  to: Vec3;
  kind: 'walk' | 'stairs' | 'phase';
  phase?: PhaseRoute;
  /** For a doorway: the room on the other side. */
  entersRoomId?: string;
}

export class DadaMistriAI {
  readonly state: DadaMistriState;
  readonly planner: WallPhasePlanner;
  private goal: Goal | null = null;
  private goalIsNoise = false;
  private urgent = false;
  private interest = 0;
  private waitUntilMs = 0;
  private restUntilMs = 0;
  private phaseReadyAtMs: number;
  private chaseTargetId: string | null = null;
  private lastSeenAtMs = 0;
  private telegraph: { route: PhaseRoute; startedAtMs: number; lengthMs: number } | null = null;
  /** A flight he started on. He always walks it to the end, even if the stairs move away. */
  private stairLeg: Vec3 | null = null;
  private roomId: string;
  /** Floor plan of every crawl tunnel, grown by his clearance. */
  private readonly keepOut: ReadonlyArray<{ storey: Storey; aabb: Aabb }>;

  constructor(private readonly match: Match, private readonly rules: CatchRules, spawn: { position: Vec3; roomId: string }) {
    const [x, y, z] = spawn.position;
    this.state = { x, y, z, yaw: 0, storey: storeyFromY(y), aiState: 'patrol', phaseTelegraph: null };
    this.planner = new WallPhasePlanner(match.castle);
    this.roomId = spawn.roomId;
    this.phaseReadyAtMs = match.nowMs + PHASE_COOLDOWN_MS;
    this.keepOut = match.castle.tunnels.map(({ storey, aabb: { min, max } }) => ({
      storey,
      aabb: {
        min: [min[0] - TUNNEL_CLEARANCE, min[1], min[2] - TUNNEL_CLEARANCE],
        max: [max[0] + TUNNEL_CLEARANCE, max[1], max[2] + TUNNEL_CLEARANCE],
      },
    }));
  }

  /** The room he is in, or was in last. Never a tunnel. */
  get currentRoomId(): string {
    return this.roomId;
  }

  /** The room he is heading for, or null while he stands and listens. */
  get goalRoomId(): string | null {
    return this.goal?.roomId ?? null;
  }

  /** Step 4 of the tick. */
  tick(): void {
    const { match, state } = this;
    if (state.aiState === 'wall_phase') {
      this.finishPhase();
      return;
    }
    if (match.nowMs < this.restUntilMs) return;
    this.interest = Math.max(this.interest - INTEREST_DECAY * (TICK_MS / 1000), 0);

    if (this.catchSomeone()) return;
    const spotted = this.findTarget();
    if (spotted) this.startChase(spotted);
    else if (state.aiState !== 'chase') this.listen();

    if (state.aiState === 'wall_telegraph') this.continueTelegraph();
    else if (state.aiState === 'chase') this.chase();
    else this.wander();
    // He may have just run into somebody.
    if (this.state.aiState === 'chase') this.catchSomeone();
  }

  // --- Senses --------------------------------------------------------------------------------

  private canSense(player: MatchPlayer): boolean {
    return isFree(player) && player.tunnelId === null && this.rules.canCatch(player);
  }

  private hasClearView(player: MatchPlayer): boolean {
    const { x, y, z } = this.state;
    const { state } = player;
    return hasLineOfSight([x, y + EYE_HEIGHT, z],
      [state.x, state.y + PLAYER_CAPSULE[state.posture].height * 0.8, state.z], this.match.opaque);
  }

  /** Somebody in his short sight cone, or close enough to touch. */
  private findTarget(): MatchPlayer | null {
    const { state } = this;
    let nearest: MatchPlayer | null = null;
    let nearestDistance = Infinity;
    for (const player of this.match.players.values()) {
      const distance = distance3(state, player.state);
      if (distance > VISION_RANGE || distance >= nearestDistance || !this.canSense(player)) continue;
      const isTouching = distance < CONTACT_RANGE;
      const bearing = yawTowards(player.state.x - state.x, player.state.z - state.z);
      const isInCone = angleBetween(bearing, state.yaw) <= VISION_HALF_ANGLE;
      const isHiding = player.state.posture !== 'stand' && player.speed < STILL_SPEED && !player.flashlight;
      if (!isTouching && (!isInCone || isHiding)) continue;
      if (!this.hasClearView(player)) continue;
      nearest = player;
      nearestDistance = distance;
    }
    return nearest;
  }

  private catchSomeone(): boolean {
    for (const player of this.match.players.values()) {
      if (!isPlaying(player) || player.tunnelId !== null || !this.rules.canCatch(player)) continue;
      if (distance3(this.state, player.state) >= CATCH_RANGE || !this.hasClearView(player)) continue;
      this.rules.onPlayerCaught(player);
      this.returnToPatrol();
      this.restUntilMs = this.match.nowMs + REST_AFTER_CATCH_MS;
      return true;
    }
    return false;
  }

  private listen(): void {
    const { state, match } = this;
    const heard = match.noise.heardBy(state, this.rules.aiModifiers().hearing, HEARING_THRESHOLD).pop();
    if (!heard || heard.perceived < this.interest) return;
    const goal = this.reachableGoal(heard.event);
    if (!goal) return;
    this.interest = heard.perceived;
    this.urgent = heard.event.loudness >= LOUDNESS_TIER.high;
    if (this.urgent) {
      this.phaseReadyAtMs = Math.min(this.phaseReadyAtMs, match.nowMs + URGENT_PHASE_COOLDOWN_MS * this.rules.aiModifiers().phaseCooldown);
    }
    this.goal = goal;
    this.goalIsNoise = true;
    this.waitUntilMs = 0;
    // A telegraphed wall is walked through first, so that the warning is never a false alarm.
    if (state.aiState !== 'wall_telegraph') state.aiState = 'investigate';
  }

  /** Somewhere to stand near a sound. For sounds in a tunnel, that is one of the rooms it opens onto. */
  private reachableGoal(event: Pick<NoiseEvent, 'x' | 'y' | 'z' | 'storey'>): Goal | null {
    const { castle } = this.match;
    const room = roomOfFeet(castle, event) ?? nearestRoom(castle, event, event.storey);
    return room && this.goalIn(room, event);
  }

  private goalIn(room: CastleRoom, point: { x: number; z: number }): Goal {
    return this.goalClearOfTunnels(room, clampInside(room.aabb, point, 0.4));
  }

  private goalClearOfTunnels(room: CastleRoom, point: PointXZ): Goal {
    return { roomId: room.id, ...moveOutside(this.keepOutOn(room.storey), point, this.isIn([room.id], room.storey)) };
  }

  private keepOutOn(storey: Storey): Aabb[] {
    return this.keepOut.filter((tunnel) => tunnel.storey === storey).map(({ aabb }) => aabb);
  }

  private isIn(roomIds: ReadonlyArray<string | undefined>, storey: Storey): (spot: PointXZ) => boolean {
    return ({ x, z }) => {
      const room = roomOfFeet(this.match.castle, { x, y: storeyFloorY(storey), z });
      return room !== null && roomIds.includes(room.id);
    };
  }

  // --- Patrol and investigate ------------------------------------------------------------------

  private wander(): void {
    const { match, state } = this;
    if (match.nowMs < this.waitUntilMs) {
      state.yaw += 1.2 * (TICK_MS / 1000); // Looks around while he listens.
      return;
    }
    if (!this.goal) {
      if (state.aiState === 'investigate') this.returnToPatrol();
      this.goal = this.pickPatrolGoal();
      this.goalIsNoise = false;
    }
    if (this.travel(this.goal, this.speedFor(state.aiState === 'investigate' ? 'investigate' : 'patrol'), true) !== 'arrived') return;
    this.goal = null;
    this.urgent = false;
    this.waitUntilMs = match.nowMs + (state.aiState === 'investigate' ? SEARCH_MS : match.rng.range(...PATROL_PAUSE_MS));
  }

  private pickPatrolGoal(): Goal {
    const { rng, castle } = this.match;
    const favourites = this.rules.aiModifiers().patrolRoomIds;
    const open = this.match.openStoreys();
    const rooms = castle.rooms.filter((room) => open.includes(room.storey) && room.id !== this.roomId && room.id !== 'room_1_faucet_vault');
    const favourite = rooms.filter((room) => favourites.includes(room.id));
    const near = rooms.filter((room) => room.storey === this.state.storey);
    const roll = rng.next();
    const pool = roll < 0.35 && favourite.length > 0 ? favourite : roll < 0.8 && near.length > 0 ? near : rooms;
    const room = rng.pick(pool.length > 0 ? pool : castle.rooms);
    return this.goalIn(room, {
      x: rng.range(room.aabb.min[0], room.aabb.max[0]), z: rng.range(room.aabb.min[2], room.aabb.max[2]),
    });
  }

  private returnToPatrol(): void {
    this.state.aiState = 'patrol';
    this.state.phaseTelegraph = null;
    this.telegraph = null;
    this.goal = null;
    this.goalIsNoise = false;
    this.urgent = false;
    this.chaseTargetId = null;
    this.interest = 0;
    this.waitUntilMs = 0;
  }

  // --- Chase -----------------------------------------------------------------------------------

  private startChase(player: MatchPlayer): void {
    this.state.aiState = 'chase';
    this.state.phaseTelegraph = null;
    this.telegraph = null;
    this.chaseTargetId = player.state.id;
    this.lastSeenAtMs = this.match.nowMs;
    this.goal = null;
    this.waitUntilMs = 0;
  }

  private chase(): void {
    const { match, state } = this;
    const target = match.players.get(this.chaseTargetId ?? '');
    if (!target || !isFree(target) || !this.rules.canCatch(target)) {
      this.returnToPatrol();
      return;
    }
    if (target.tunnelId !== null) {
      this.giveUpAtTunnel(target, target.tunnelId);
      return;
    }
    if (distance3(state, target.state) <= CHASE_SIGHT_RANGE && this.hasClearView(target)) this.lastSeenAtMs = match.nowMs;
    const room = roomOfFeet(match.castle, target.state) ?? nearestRoom(match.castle, target.state, target.state.storey);
    if (match.nowMs - this.lastSeenAtMs > CHASE_MEMORY_MS) {
      this.investigate(room && this.goalIn(room, target.state));
      return;
    }
    if (room) this.travel(this.goalClearOfTunnels(room, target.state), this.speedFor('chase'), false, target.state);
  }

  /** INV-05: he cannot follow. He searches this end, or goes to wait at the other one. */
  private giveUpAtTunnel(target: MatchPlayer, tunnelId: string): void {
    const { castle, rng } = this.match;
    const tunnel = castle.tunnels.find(({ id }) => id === tunnelId);
    const ends = castle.rooms.filter(({ id }) => tunnel?.connects.includes(id));
    const farEnds = ends.filter(({ id }) => id !== this.roomId);
    const room = farEnds.length > 0 && rng.next() < 0.5 ? rng.pick(farEnds) : ends.find(({ id }) => id === this.roomId) ?? ends[0];
    this.investigate(room ? this.goalIn(room, target.state) : null);
  }

  private investigate(goal: Goal | null): void {
    this.returnToPatrol();
    if (!goal) return;
    this.state.aiState = 'investigate';
    this.goal = goal;
    this.goalIsNoise = true;
    this.interest = LOUDNESS_TIER.medium;
  }

  // --- Walking through walls ---------------------------------------------------------------------

  private startTelegraph(route: PhaseRoute): void {
    const { match, state } = this;
    this.telegraph = { route, startedAtMs: match.nowMs, lengthMs: match.rng.range(...TELEGRAPH_MS) };
    state.aiState = 'wall_telegraph';
    state.yaw = yawTowards(route.exit[0] - route.entry[0], route.exit[2] - route.entry[2]);
    state.phaseTelegraph = { wallId: route.link.wallId, exitRoomId: route.link.toRoomId, progress: 0 };
  }

  private continueTelegraph(): void {
    const { match, state, telegraph } = this;
    if (!telegraph || !state.phaseTelegraph) return;
    state.phaseTelegraph.progress = Math.min((match.nowMs - telegraph.startedAtMs) / telegraph.lengthMs, 1);
    if (state.phaseTelegraph.progress >= 1) state.aiState = 'wall_phase';
  }

  private finishPhase(): void {
    const { match, state, telegraph } = this;
    if (!telegraph) return;
    const { exit } = telegraph.route;
    // Walls are crossed on foot; a cut-off storey is left in one go.
    this.stepTo(exit, telegraph.route.isRelocation ? Infinity : this.speedFor('wall_phase') * (TICK_MS / 1000));
    if (!this.isAt(exit)) return;
    state.phaseTelegraph = null;
    this.telegraph = null;
    this.roomId = telegraph.route.link.toRoomId;
    this.phaseReadyAtMs = match.nowMs + PHASE_COOLDOWN_MS * this.rules.aiModifiers().phaseCooldown;
    const target = this.findTarget();
    if (target) this.startChase(target);
    else state.aiState = 'investigate';
  }

  // --- Movement ------------------------------------------------------------------------------------

  private speedFor(action: keyof typeof SPEED): number {
    return SPEED[action] * this.rules.aiModifiers().speed;
  }

  private isAt([x, y, z]: Vec3): boolean {
    return distance3(this.state, { x, y, z }) < 1e-3;
  }

  /** Walks towards a point, around any crawl tunnel. Returns the distance left over, 0 if it was not reached. */
  private moveTo(to: Vec3, reach: number): number {
    let left = reach;
    for (const point of this.wayTo(to)) {
      left = this.stepTo(point, left);
      if (!this.isAt(point)) return 0;
    }
    return left;
  }

  /** INV-05: the walls of a room do not stop him, so he has to choose a way that misses the tunnels. */
  private wayTo(to: Vec3): Vec3[] {
    const { match, state } = this;
    const [x, y, z] = to;
    if (Math.abs(y - state.y) > MAX_STEP_HEIGHT) return [to]; // Stairs.
    const boxes = this.keepOutOn(state.storey);
    // Corners in the next room lie behind masonry.
    const isHere = this.isIn(
      [this.roomId, roomOfFeet(match.castle, state)?.id, roomOfFeet(match.castle, { x, y, z })?.id], state.storey,
    );
    const start = moveOutside(boxes, state, isHere);
    const way = wayAround(start, moveOutside(boxes, { x, z }, isHere), boxes, isHere);
    return [...(distanceXZ(start, state) > 0 ? [start] : []), ...way].map((point): Vec3 => [point.x, y, point.z]);
  }

  /** Steps straight towards a point and returns the distance left over, 0 if it was not reached. */
  private stepTo([x, y, z]: Vec3, reach: number): number {
    const { state } = this;
    const gap = distance3(state, { x, y, z });
    if (distanceXZ(state, { x, z }) > 1e-3) state.yaw = yawTowards(x - state.x, z - state.z);
    const share = gap <= reach ? 1 : reach / gap;
    state.x += (x - state.x) * share;
    state.y += (y - state.y) * share;
    state.z += (z - state.z) * share;
    state.storey = storeyFromY(state.y);
    this.roomId = this.telegraph ? this.roomId : roomOfFeet(this.match.castle, state)?.id ?? this.roomId;
    return Math.max(reach - gap, 0);
  }

  private travel(goal: Goal, speed: number, mayPhase: boolean, prey?: Point3): 'moving' | 'arrived' {
    let reach = speed * (TICK_MS / 1000);
    // Finish the stairs first: halfway up there is no room to plan from.
    if (this.stairLeg) {
      reach = this.moveTo(this.stairLeg, reach);
      if (!this.isAt(this.stairLeg)) return 'moving';
      this.stairLeg = null;
    }
    for (const leg of this.planLegs(goal, mayPhase, prey)) {
      if (leg.kind === 'stairs') this.stairLeg = leg.to;
      reach = this.moveTo(leg.to, reach);
      if (!this.isAt(leg.to)) return 'moving';
      this.stairLeg = null;
      // Inside the thickness of the wall he is in neither room. Without this he would turn back to the
      // doorway on every tick and never leave it.
      if (leg.entersRoomId) this.roomId = leg.entersRoomId;
      if (leg.phase) {
        this.startTelegraph(leg.phase);
        return 'moving';
      }
    }
    return 'arrived';
  }

  private planLegs(goal: Goal, mayPhase: boolean, prey?: Point3): Leg[] {
    const { match, planner, state } = this;
    const allowPhase = mayPhase && match.nowMs >= this.phaseReadyAtMs;
    const legs: Leg[] = [];
    const flight = prey && this.flightUnder(prey);
    if (flight) return flight;
    if (goal.roomId !== this.roomId) {
      // Drawn by a loud noise next door, he comes straight through the wall.
      const shortcut = allowPhase && this.goalIsNoise && this.urgent ? planner.findLink(this.roomId, goal.roomId) : null;
      const shortcutRoute = shortcut && planner.route(shortcut);
      if (shortcutRoute) return [{ to: shortcutRoute.entry, kind: 'phase', phase: shortcutRoute }];

      const path = planner.findRoute(match.navGraph('dada'), this.roomId, goal.roomId, allowPhase);
      if (!path) return this.planRelocation(goal, mayPhase);
      for (const edge of path.edges) {
        if (edge.kind === 'wall_phase') {
          const link = match.castle.wallPhaseLinks.find(({ id }) => id === edge.viaId);
          const phase = link && planner.route(link);
          if (phase) legs.push({ to: phase.entry, kind: 'phase', phase });
          return legs; // The rest is planned again on the other side.
        }
        edge.waypoints.forEach((to, index) => legs.push({
          to, kind: edge.kind === 'stairs' && index === 1 ? 'stairs' : 'walk',
          ...(edge.kind === 'doorway' && { entersRoomId: edge.to }),
        }));
      }
      const last = match.castle.rooms.find(({ id }) => id === goal.roomId);
      legs.push({ to: [goal.x, storeyFloorY(last?.storey ?? state.storey), goal.z], kind: 'walk' });
      return legs;
    }
    return [{ to: [goal.x, storeyFloorY(state.storey), goal.z], kind: 'walk' }];
  }

  /**
   * No stairs lead to the goal, which happens on storeys sealed by fog. He goes into the masonry where
   * he stands and comes out of a wall in the goal room, with the usual telegraph.
   */
  private planRelocation(goal: Goal, mayPhase: boolean): Leg[] {
    const here: Vec3 = [this.state.x, this.state.y, this.state.z];
    const phase = mayPhase ? this.planner.relocation(goal.roomId, here) : null;
    return [phase ? { to: here, kind: 'phase', phase } : { to: here, kind: 'walk' }];
  }

  /** Prey on a flight that starts or ends in this room: walk to the near end and then along it. */
  private flightUnder(prey: Point3): Leg[] | null {
    const { match, state } = this;
    if (prey.y - storeyFloorY(storeyFromY(prey.y)) <= MAX_STEP_HEIGHT) return null;
    for (const shaft of match.castle.stairShafts) {
      const flight = match.stairConnections.get(shaft.id);
      const isLanding = shaft.landings.some(({ storey, roomId }) => roomId === this.roomId && flight?.includes(storey));
      if (!flight || !isLanding || !isOnFlight(shaft, flight, prey)) continue;
      const [foot, head] = stairFlightEnds(shaft, flight);
      const [near, far] = state.storey === flight[0] ? [foot, head] : [head, foot];
      return [{ to: near, kind: 'walk' }, { to: far, kind: 'stairs' }];
    }
    return null;
  }
}

function nearestRoom(castle: CastleData, point: { x: number; z: number }, storey: Storey): CastleRoom | null {
  let nearest: CastleRoom | null = null;
  let nearestDistance = Infinity;
  for (const room of castle.rooms) {
    if (room.storey !== storey) continue;
    const distance = distanceXZ(clampInside(room.aabb, point, 0), point);
    if (distance < nearestDistance) {
      nearest = room;
      nearestDistance = distance;
    }
  }
  return nearest;
}
