import { describe, expect, it } from 'vitest';
import { CASTLE_DATA, areActiveStoreysConnected, defaultStairConnections, validateCastle, type CastleData } from '../src/index.js';

describe('castle-data.json', () => {
  it('meets the authoring contract', () => {
    expect(validateCastle(CASTLE_DATA)).toEqual([]);
  });

  it('starts with all storeys connected', () => {
    expect(areActiveStoreysConnected(defaultStairConnections(CASTLE_DATA.stairShafts).values())).toBe(true);
  });

  it('offers somewhere to put heavy cargo and never hides a key in the sealed vault', () => {
    expect(CASTLE_DATA.spawns.items.some((spawn) => spawn.allowsHeavyCargo)).toBe(true);
    const keyRooms = CASTLE_DATA.spawns.keys.map(({ roomId }) => roomId);
    expect(CASTLE_DATA.rooms.map(({ id }) => id)).toEqual(expect.arrayContaining(['room_1_faucet_vault', 'room_1_antechamber']));
    expect(keyRooms).not.toContain('room_1_faucet_vault');
    expect(keyRooms).not.toContain('room_1_antechamber');
  });
});

describe('validateCastle', () => {
  it('reports stairs that cannot connect the castle', () => {
    const broken: CastleData = { ...CASTLE_DATA, stairShafts: CASTLE_DATA.stairShafts.slice(0, 3) };
    expect(validateCastle(broken).join('\n')).toContain('INV-09');
  });

  it('reports a wall standing in a tunnel', () => {
    const tunnel = CASTLE_DATA.tunnels[0]!;
    const broken: CastleData = {
      ...CASTLE_DATA, walls: [...CASTLE_DATA.walls, { id: 'col_wall_1_plug', storey: tunnel.storey, aabb: tunnel.aabb }],
    };
    expect(validateCastle(broken).join('\n')).toContain(`${tunnel.id}: blocked by col_wall_1_plug`);
  });
});
