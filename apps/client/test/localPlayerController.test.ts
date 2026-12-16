import {
  CASTLE_DATA, CASTLE_BOUNDS, EYE_HEIGHT_CRAWL, EYE_HEIGHT_STAND, MOVE_SPEED, aabbCenter, storeyFloorY,
  type CharacterBody, type FilteredRoomState, type PlayerState,
} from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import {
  IDLE_INTENT, LocalPlayerController, buildPredictionWorld, closedDoorsOf, hasCrossedBridge, predictStep, replayInputs,
  type MoveIntent, type PendingInput, type PlayerInputMessage,
} from '../src/player/LocalPlayerController.js';
import { escapeMode, player, roomState, stairs, survivalMode } from './helpers.js';

const FORWARD: MoveIntent = { ...IDLE_INTENT, moveZ: 1 };
const input = (seq: number, extra: Partial<PlayerInputMessage> = {}): PlayerInputMessage => ({
  type: 'player_input', seq, dtMs: 50, moveX: 0, moveZ: 1, yaw: 0, pitch: 0, sprint: false, crouch: false, flashlight: false, ...extra,
});
const step = MOVE_SPEED.stand * 0.05;

describe('prediction world', () => {
  const { aabb } = CASTLE_DATA.bridgeSite;

  it('is solid at the chasm until the bridge is finished', () => {
    const solidAt = (bridgeProgress: number) =>
      buildPredictionWorld(CASTLE_DATA, roomState({ mode: escapeMode({ bridgeProgress }) }), null).solids.includes(aabb);
    expect([0, 50, 99.9, 100].map(solidAt)).toEqual([true, true, true, false]);
    expect(buildPredictionWorld(CASTLE_DATA, roomState({ mode: survivalMode as never }), null).solids).not.toContain(aabb);
  });

  it('stops the player at the edge of the chasm and lets them cross the finished bridge', () => {
    const walk = (bridgeProgress: number): CharacterBody => {
      const world = buildPredictionWorld(CASTLE_DATA, roomState({ mode: escapeMode({ bridgeProgress }) }), null);
      let body: CharacterBody = { x: 0, y: 0, z: 6, posture: 'stand' };
      for (let seq = 1; seq <= 60; seq += 1) body = predictStep(body, input(seq), null, world);
      return body;
    };
    expect(walk(99).z).toBeCloseTo(aabb.min[2] - 0.35, 3);
    expect(walk(100).z).toBeGreaterThan(aabb.max[2]);
  });

  it('opens each faucet door once it is unlocked, and never in Survival', () => {
    const mode = escapeMode();
    mode.doors.door_1.unlocked = true;
    expect(closedDoorsOf({ mode })).toEqual(['door_2']);
    expect(closedDoorsOf({ mode: survivalMode as never })).toEqual(['door_1', 'door_2']);
  });

  it('seals a captured player inside the cell, without tunnels or stairs', () => {
    for (const cell of CASTLE_DATA.cells) {
      const world = buildPredictionWorld(CASTLE_DATA, roomState(), cell.id);
      expect(world).toMatchObject({ tunnels: [], ramps: [], bounds: cell.aabb });
      const [x, , z] = aabbCenter(cell.aabb);
      let body: CharacterBody = { x, y: storeyFloorY(cell.storey), z, posture: 'stand' };
      for (let seq = 1; seq <= 200; seq += 1) {
        body = predictStep(body, input(seq, { yaw: seq / 12, sprint: true }), null, world);
        expect(body.x).toBeGreaterThanOrEqual(cell.aabb.min[0] + 0.349);
        expect(body.x).toBeLessThanOrEqual(cell.aabb.max[0] - 0.349);
        expect(body.z).toBeGreaterThanOrEqual(cell.aabb.min[2] + 0.349);
        expect(body.z).toBeLessThanOrEqual(cell.aabb.max[2] - 0.349);
      }
    }
    expect(buildPredictionWorld(CASTLE_DATA, roomState(), null).bounds).toEqual(CASTLE_BOUNDS);
  });

  it('recognises who has crossed the bridge', () => {
    const at = (bridgeProgress: number, z: number) => hasCrossedBridge(CASTLE_DATA, { mode: escapeMode({ bridgeProgress }) }, { x: 0, y: 0, z });
    expect([at(100, 12.5), at(100, 11), at(99, 12.5)]).toEqual([true, false, false]);
  });
});

describe('replayInputs', () => {
  const world = buildPredictionWorld(CASTLE_DATA, roomState(), null);
  const pending = [1, 2, 3, 4].map((seq): PendingInput => ({ message: input(seq), result: { x: 99, y: 0, z: 0, posture: 'stand' } }));
  const start: CharacterBody = { x: 0, y: 0, z: -12, posture: 'stand' };

  it('repeats only what the server has not acknowledged, from the server’s position', () => {
    const { body, pending: kept } = replayInputs(start, pending, 2, null, world);
    expect(kept.map(({ message }) => message.seq)).toEqual([3, 4]);
    expect(body.z).toBeCloseTo(-12 + 2 * step);
    expect(kept.at(-1)!.result).toEqual(body);
  });

  it('is the server position itself when everything is acknowledged', () => {
    expect(replayInputs(start, pending, 4, null, world)).toEqual({ body: start, pending: [] });
  });

  it('slows down for heavy cargo and keeps it out of tunnels (INV-06)', () => {
    const bricks = { entityId: 'bricks#1', kind: 'bricks', isHeavyCargo: true } as const;
    expect(replayInputs(start, pending, 3, bricks, world).body.z).toBeCloseTo(-12 + step * MOVE_SPEED.heavyCargoMultiplier);
    const tunnel = CASTLE_DATA.tunnels[0]!;
    const z = aabbCenter(tunnel.aabb)[2];
    const enter = Array.from({ length: 40 }, (_, index): PendingInput =>
      ({ message: input(index + 1, { yaw: Math.PI / 2 }), result: start }));
    const from: CharacterBody = { x: tunnel.aabb.min[0] - 1, y: 0, z, posture: 'stand' };
    expect(replayInputs(from, enter, 0, null, world).body).toMatchObject({ posture: 'crawl' });
    expect(replayInputs(from, enter, 0, bricks, world).body.x).toBeLessThan(tunnel.aabb.min[0]);
  });
});

describe('LocalPlayerController', () => {
  const started = (extra: Partial<PlayerState> = {}) => {
    const controller = new LocalPlayerController();
    controller.onSnapshot(roomState({ players: [player({ z: -12, ...extra })] }), 0);
    return controller;
  };
  const snapshot = (extra: Partial<PlayerState>, state: Partial<FilteredRoomState> = {}) =>
    roomState({ players: [player({ z: -12, ...extra })], ...state });

  it('moves at once, numbers its inputs and waits for the server', () => {
    const controller = started();
    const sent = [0, 1, 2].flatMap((frame) => controller.update(50, FORWARD, frame * 50));
    expect(sent.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    expect(sent[0]).toMatchObject({ type: 'player_input', dtMs: 50, moveZ: 1, yaw: 0 });
    expect(controller.body.z).toBeCloseTo(-12 + 3 * step);
    expect(controller.pendingCount).toBe(3);
  });

  it('keeps its prediction while the server agrees to within 0.15 m', () => {
    const controller = started();
    for (let frame = 0; frame < 4; frame += 1) controller.update(50, FORWARD, frame * 50);
    expect(controller.onSnapshot(snapshot({ z: -12 + 2 * step + 0.1, lastAckInputSeq: 2 }), 200)).toBe(false);
    expect(controller.body.z).toBeCloseTo(-12 + 4 * step);
    expect(controller.pendingCount).toBe(2);
  });

  it('replays unacknowledged inputs after a larger error, and hides the jump', () => {
    const controller = started();
    for (let frame = 0; frame < 4; frame += 1) controller.update(50, FORWARD, frame * 50);
    const before = controller.eye(200);
    expect(controller.onSnapshot(snapshot({ x: 0.5, z: -12 + 2 * step, lastAckInputSeq: 2 }), 200)).toBe(true);
    expect(controller.body.x).toBeCloseTo(0.5);
    expect(controller.body.z).toBeCloseTo(-12 + 4 * step);
    expect(controller.eye(200).x).toBeCloseTo(before.x);
    for (let frame = 0; frame < 30; frame += 1) controller.update(50, IDLE_INTENT, 250 + frame * 50);
    expect(controller.eye(1750).x).toBeCloseTo(0.5, 2);
  });

  it('snaps to a respawn instead of gliding there', () => {
    const controller = started();
    controller.update(50, FORWARD, 0);
    controller.onSnapshot(snapshot({ x: 4, y: 8, z: -11, storey: 3, lastAckInputSeq: 1 }), 100);
    expect(controller.eye(100)).toMatchObject({ x: 4, z: -11 });
    expect(controller.storey).toBe(3);
  });

  it('adds up short frames but still shows them', () => {
    const controller = started();
    expect(controller.update(5, FORWARD, 0)).toEqual([]);
    expect(controller.eye(5).z).toBeGreaterThan(-12);
    expect(controller.body.z).toBe(-12);
    expect(controller.update(8, FORWARD, 8)).toMatchObject([{ seq: 1, dtMs: 13 }]);
  });

  it('turns right towards -X, as the right-handed world requires', () => {
    const controller = started();
    controller.look(Math.PI / 2, 0);
    for (let frame = 0; frame < 4; frame += 1) controller.update(50, FORWARD, frame * 50);
    expect(controller.body.x).toBeCloseTo(-4 * step);
    controller.look(0, 99);
    expect(controller.pitch).toBeLessThan(Math.PI / 2);
  });

  it('lowers the camera smoothly on the way into a tunnel', () => {
    const { aabb } = CASTLE_DATA.tunnels[0]!;
    const controller = started({ x: aabb.min[0] - 0.4, z: aabbCenter(aabb)[2] });
    controller.yaw = Math.PI / 2;
    const heights: number[] = [];
    for (let frame = 0; frame < 60; frame += 1) {
      controller.update(16, FORWARD, frame * 16);
      heights.push(controller.eye(frame * 16).y);
    }
    expect(controller.body.posture).toBe('crawl');
    expect(heights[0]).toBeGreaterThan(1.3);
    expect(heights.at(-1)).toBeCloseTo(EYE_HEIGHT_CRAWL, 1);
    expect(heights.every((height, index) => index === 0 || height <= heights[index - 1]! + 1e-9)).toBe(true);
    expect(Math.max(...heights)).toBeLessThanOrEqual(EYE_HEIGHT_STAND);
  });

  it('is carried along by a shifting staircase', () => {
    const shaft = CASTLE_DATA.stairShafts.find(({ connections }) => connections.some(([low]) => low === 1) && connections.some(([low]) => low === 2))!;
    const [x, , z] = aabbCenter(shaft.aabb);
    const withShaft = (change: object) => stairs().map((state) => (state.id === shaft.id ? { ...state, ...change } : state));
    const controller = new LocalPlayerController();
    const riding = player({ x, y: 2, z });
    controller.onSnapshot(roomState({ players: [riding], stairs: withShaft({ connection: [1, 2] }) }), 0);
    controller.onSnapshot(roomState({
      players: [riding], stairs: withShaft({ phase: 'shifting', connection: null, nextConnection: [2, 3], progress: 0 }),
    }), 50);
    for (let frame = 1; frame <= 20; frame += 1) controller.update(50, IDLE_INTENT, 50 + frame * 50);
    expect(controller.body.y).toBeCloseTo(3, 3); // A quarter of the way up to the next storey after one second.
  });

  it('sends nothing once eliminated, across the bridge or after the match', () => {
    const cases: FilteredRoomState[] = [
      snapshot({ role: 'eliminated_spectator' }), snapshot({}, { phase: 'ended' }), roomState({ players: [] }),
      snapshot({ z: 12.6 }, { mode: escapeMode({ bridgeProgress: 100 }) }),
    ];
    for (const state of cases) {
      const controller = started();
      controller.onSnapshot(state, 50);
      expect(controller.update(50, FORWARD, 100)).toEqual([]);
    }
  });

  it('keeps counting up after a reset, because the server rejects old numbers', () => {
    const controller = started();
    controller.update(50, FORWARD, 0);
    controller.reset();
    controller.onSnapshot(snapshot({ x: 3 }), 100);
    expect(controller.body.x).toBe(3);
    expect(controller.update(50, FORWARD, 150)[0]!.seq).toBe(2);
  });
});
