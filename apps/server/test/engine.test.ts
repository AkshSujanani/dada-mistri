import { describe, expect, it } from 'vitest';
import {
  CASTLE_DATA, HEAVY_CARGO_KINDS, MOVE_SPEED, aabbCenter, type NoiseEvent,
} from '@dada-mistri/shared';
import {
  MAX_QUEUED_INPUTS, parseClientMessage, queuePlayerInput, sanitizeConfigPatch, sanitizeName, sanitizePlayerInput,
} from '../src/engine/InputValidator.js';
import { NoisePriorityQueue } from '../src/engine/NoiseSystem.js';
import { act, eventsOf, give, input, makeLoop, makeMatch, pickup, steps, walk, YAW } from './helpers.js';

describe('input validation', () => {
  it('rejects malformed frames', () => {
    const bad = [
      '', 'x', 'null', '[]', '42', '{}', '{"type":"nope"}', '{"type":"toString"}', '{"type":"__proto__"}',
      '{"type":"player_input","seq":1}', '{"type":"player_input","seq":1,"dtMs":"50","moveX":0,"moveZ":0,"yaw":0,"pitch":0}',
      '{"type":"interact_world","targetId":"a","action":"explode"}', '{"type":"interact_world","targetId":7,"action":"use"}',
      '{"type":"puzzle_submit","doorId":"door_3"}', '{"type":"voice_level","rms":null}',
      '{"type":"throw_held_item","dirX":1e999,"dirY":0,"dirZ":0,"power":1}',
      '{"type":"quick_ping","kind":"danger","x":0,"y":0,"z":0,"storey":9}',
      '{"type":"join_room","protocolVersion":1,"roomCode":"A","name":"a","role":"eliminated_spectator"}',
      '{"type":"admin_update_config","config":{"mode":"creative"}}', '{"type":"admin_update_config"}',
    ];
    for (const text of bad) expect(parseClientMessage(text), text).toBeNull();
    expect(parseClientMessage(JSON.stringify(input(1)))).toEqual(input(1));
  });

  it('keeps only known settings', () => {
    expect(sanitizeConfigPatch({ mode: 'survival', cheat: true })).toEqual({ mode: 'survival' });
    expect(sanitizeConfigPatch({ proximityVoiceEnabled: 'yes' })).toBeNull();
    expect(sanitizeName('  Ak\u0000sh‮ ')).toBe('Aksh');
    expect(sanitizeName(' \n ')).toBeNull();
    expect(sanitizeName('x'.repeat(25))).toBeNull();
  });

  it('clamps movement and insists on increasing sequence numbers', () => {
    expect(sanitizePlayerInput(input(5, { moveX: 9, moveZ: -9, dtMs: 9999, pitch: 7, yaw: 3 * Math.PI }), 4))
      .toMatchObject({ seq: 5, moveX: 1, moveZ: -1, dtMs: 250, pitch: Math.PI / 2, yaw: expect.closeTo(Math.PI) });
    expect(sanitizePlayerInput(input(5), 5)).toBeNull();
    expect(sanitizePlayerInput(input(1.5), 0)).toBeNull();
    for (const key of ['dtMs', 'moveX', 'moveZ', 'yaw', 'pitch'] as const) {
      expect(sanitizePlayerInput(input(1, { [key]: NaN }), 0), key).toBeNull();
      expect(sanitizePlayerInput(input(1, { [key]: Infinity }), 0), key).toBeNull();
    }
    expect(sanitizePlayerInput(input(1, { dtMs: -50 }), 0)).toBeNull();
  });

  it('does not let a client move faster by sending more time than has passed', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
    match.placePlayer(player(1), [-4, 8, 0]);
    const startX = player(1).state.x;
    let seq = 0;
    for (let tick = 0; tick < 20; tick += 1) {
      for (let burst = 0; burst < 5; burst += 1) queuePlayerInput(player(1), input(++seq, { dtMs: 250, moveZ: 1, yaw: YAW.plusX }));
      loop.step();
    }
    expect(player(1).inputs.length).toBeLessThanOrEqual(MAX_QUEUED_INPUTS);
    expect(player(1).state.x - startX).toBeGreaterThan(MOVE_SPEED.stand * 0.5);
    expect(player(1).state.x - startX).toBeLessThanOrEqual(MOVE_SPEED.stand * 1.01);
  });

  it('acknowledges three 60 FPS inputs per tick and moves at normal speed', () => {
    const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
    match.placePlayer(player(1), [-4, 8, 0]);
    let seq = 0;
    for (let tick = 0; tick < 20; tick += 1) {
      for (let frame = 0; frame < 3; frame += 1) queuePlayerInput(player(1), input(++seq, { dtMs: 50 / 3, moveZ: 1, yaw: YAW.plusX }));
      loop.step();
    }
    expect(player(1).state.lastAckInputSeq).toBe(60);
    expect(player(1).state.x).toBeCloseTo(-4 + MOVE_SPEED.stand);
  });
});

const TUNNEL = CASTLE_DATA.tunnels.find(({ id }) => id === 'tunnel_1_crypt_bypass')!;
const TUNNEL_Z = aabbCenter(TUNNEL.aabb)[2];

describe('INV-02 single slot', () => {
  it('refuses a second item and anything out of reach or behind a wall', () => {
    const { loop, match, player } = makeLoop({ mode: 'survival' }, 2);
    match.items.clear();
    match.placePlayer(player(1), [-5, 0, 10]);
    const [brick, bottle, far, hidden] = [
      match.createItem('throw_brick'), match.createItem('throw_bottle'), match.createItem('dust_pouch'), match.createItem('sound_bait'),
    ];
    match.placeItem(brick, { x: -4.5, y: 0, z: 10 });
    match.placeItem(bottle, { x: -4.5, y: 0, z: 9.5 });
    match.placeItem(far, { x: 0, y: 0, z: 10 });
    match.placeItem(hidden, { x: -6.6, y: 0, z: 10 }); // Other side of the courtyard wall.
    act(loop, player(1), pickup(far.entityId));
    act(loop, player(1), pickup(hidden.entityId));
    expect(player(1).state.heldItem).toBeNull();
    act(loop, player(1), pickup(brick.entityId));
    act(loop, player(1), pickup(bottle.entityId));
    expect(player(1).state.heldItem).toEqual(brick);
    expect(match.items.has(brick.entityId)).toBe(false);
    expect(match.items.has(bottle.entityId)).toBe(true);
    act(loop, player(1), { type: 'interact_world', action: 'drop', targetId: '' });
    expect(player(1).state.heldItem).toBeNull();
    expect(match.items.get(brick.entityId)).toMatchObject({ x: -5, y: 0, z: 10, storey: 1 });
  });

  it('INV-06: heavy cargo stops at a tunnel', () => {
    for (const kind of HEAVY_CARGO_KINDS) {
      const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
      match.placePlayer(player(1), [TUNNEL.aabb.min[0] - 1, 0, TUNNEL_Z]);
      give(match, player(1), kind);
      walk(loop, player(1), 3000, { yaw: YAW.plusX });
      expect(player(1).tunnelId).toBeNull();
      expect(player(1).state.x).toBeLessThanOrEqual(TUNNEL.aabb.min[0]);
      match.dropHeldItem(player(1));
      walk(loop, player(1), 1000, { yaw: YAW.plusX });
      expect(player(1).tunnelId).toBe(TUNNEL.id);
    }
  });
});

it('INV-06: heavy cargo cannot be pulled into a tunnel from outside', () => {
  const { loop, match, player } = makeLoop({ mode: 'escape' }, 1);
  match.placePlayer(player(1), [TUNNEL.aabb.min[0] + 0.5, 0, TUNNEL_Z]);
  loop.step();
  expect(player(1).tunnelId).toBe(TUNNEL.id);
  for (const kind of ['bricks', 'throw_brick'] as const) {
    const item = match.createItem(kind);
    match.placeItem(item, { x: TUNNEL.aabb.min[0] - 0.5, y: 0, z: TUNNEL_Z });
    act(loop, player(1), pickup(item.entityId));
    expect(player(1).state.heldItem?.kind ?? null).toBe(kind === 'bricks' ? null : kind);
  }
});

describe('noise', () => {
  const event = (extra: Partial<NoiseEvent> = {}): NoiseEvent => ({
    kind: 'thrown_sabotage', storey: 1, x: -3, y: 0, z: 10, loudness: 85, priority: 1, timestampMs: 0, sourceId: null, ...extra,
  });

  it('loses loudness over distance, through walls and between storeys', () => {
    const { match } = makeMatch();
    const { noise } = match;
    expect(noise.perceivedLoudness(event(), { storey: 1, x: -3, y: 0, z: 10 })).toBe(85);
    expect(noise.perceivedLoudness(event(), { storey: 1, x: 1, y: 0, z: 10 })).toBeCloseTo(85 - 4 * 1.5);
    // The wall between courtyard and alcove, at x = -6.
    expect(noise.perceivedLoudness(event(), { storey: 1, x: -9, y: 0, z: 10 })).toBeCloseTo(85 - 6 * 1.5 - 15);
    // Through the doorway there is nothing in the way.
    expect(noise.perceivedLoudness(event({ z: 4 }), { storey: 1, x: -9, y: 0, z: 4 })).toBeCloseTo(85 - 6 * 1.5);
    // Straight up: 25 per storey, and no wall cost on top.
    expect(noise.perceivedLoudness(event(), { storey: 3, x: -3, y: 8, z: 10 })).toBeCloseTo(85 - 8 * 1.5 - 50);
    expect(noise.perceivedLoudness(event({ kind: 'footstep', loudness: 20 }), { storey: 1, x: 5, y: 0, z: 10 })).toBe(0);
    expect(noise.perceivedLoudness(event({ kind: 'footstep', loudness: 20 }), { storey: 1, x: 5, y: 0, z: 10 }, 2)).toBeCloseTo(8);
  });

  it('ranks by perceived loudness, then priority, then age', () => {
    const queue = new NoisePriorityQueue();
    const noises = [
      { perceived: 10, event: event({ priority: 9 }) },
      { perceived: 40, event: event({ priority: 1, timestampMs: 5 }) },
      { perceived: 40, event: event({ priority: 3, timestampMs: 1 }) },
      { perceived: 40, event: event({ priority: 1, timestampMs: 9 }) },
    ];
    noises.forEach((noise) => queue.push(noise));
    expect(queue.size).toBe(4);
    expect([queue.pop(), queue.pop(), queue.pop(), queue.pop(), queue.pop()]).toEqual([noises[2], noises[3], noises[1], noises[0], undefined]);
  });

  it('tells survivors only what they can hear, without naming rivals', () => {
    const { match, sent } = makeMatch({}, 3);
    const [near, maker, far] = [...match.players.values()];
    match.placePlayer(maker!, [-3, 0, 10]);
    match.placePlayer(near!, [0, 0, 10]);
    match.placePlayer(far!, [17, 16, 13]);
    match.noise.emit({ kind: 'cough', at: maker!.state, sourceId: 'p2' });
    match.noise.aggregate();
    const heard = new Map(sent.map(({ event: message, audience }) =>
      [String(audience), message.type === 'noise_impulse' ? message.event.sourceId : 'other']));
    expect(heard).toEqual(new Map([['spectators', 'p2'], ['p1', null], ['p2', 'p2']]));
  });

  it('turns loud voices into noise, but only when voice chat is on', () => {
    const voices = (proximityVoiceEnabled: boolean, rms: number, count = 1): number => {
      const { loop, sent } = makeLoop({ mode: 'escape', proximityVoiceEnabled }, 1);
      for (let index = 0; index < count; index += 1) loop.enqueue('p1', { type: 'voice_level', rms });
      loop.step();
      return eventsOf(sent.filter(({ audience }) => audience === 'spectators'), 'noise_impulse').filter(({ event: { kind } }) => kind === 'voice').length;
    };
    expect(voices(true, 0.4)).toBe(1);
    expect(voices(true, 0.4, 5)).toBe(1);
    expect(voices(true, 0.02)).toBe(0);
    expect(voices(false, 0.4)).toBe(0);
  });

  it('slams doorways within reach', () => {
    const slams = (x: number, z: number): number => {
      const { loop, match, sent, player } = makeLoop({ mode: 'escape' }, 1);
      match.placePlayer(player(1), [x, 0, z]);
      act(loop, player(1), { type: 'interact_world', action: 'slam', targetId: '' });
      return eventsOf(sent, 'noise_impulse').filter(({ event: { kind } }) => kind === 'door_slam').length;
    };
    expect(slams(0, 0)).toBeGreaterThan(0);
    expect(slams(-5, -5)).toBe(0);
    expect(slams(12, 0)).toBe(0); // Next to door_1, which is locked.
  });
});

it('ends every player step inside the castle and advances exactly 50 ms per tick', () => {
  const { loop, match } = makeLoop({ mode: 'survival' }, 3);
  const started = match.nowMs;
  steps(loop, 1000);
  expect(match.tick).toBe(20);
  expect(match.nowMs - started).toBe(1000);
});
