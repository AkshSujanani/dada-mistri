import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MAX_PLAYERS, type CastleData } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { blockoutNodes } from '../src/blockoutCastle.js';
import { CASTLE_DATA_PATH, CastleExportError, exportCastleFromGlb, serializeCastle } from '../src/exportCastle.js';
import { readGlbNodes } from '../src/glb.js';
import { writeGlb, type GlbNodeSpec } from '../src/glbWriter.js';

const exportNodes = (nodes: GlbNodeSpec[]) => exportCastleFromGlb(writeGlb(nodes));

/** Exports the blockout castle after editing one of its nodes. */
function exportWith(name: string, edit: (node: GlbNodeSpec) => GlbNodeSpec | null) {
  const nodes = blockoutNodes();
  const index = nodes.findIndex((node) => node.name === name);
  expect(index, `fixture has no node ${name}`).toBeGreaterThanOrEqual(0);
  const edited = edit(nodes[index]!);
  nodes.splice(index, 1, ...(edited ? [edited] : []));
  return exportNodes(nodes);
}

function issuesOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CastleExportError) return error.issues.join('\n');
    throw error;
  }
  throw new Error('expected the export to fail');
}

describe('exportCastleFromGlb', () => {
  it('extracts every contract node type', () => {
    const castle = exportNodes(blockoutNodes());
    expect(castle.walls.find(({ id }) => id === 'col_wall_2_outer_north'))
      .toEqual({ id: 'col_wall_2_outer_north', storey: 2, aabb: { min: [-18, 4, -14.2], max: [18, 8, -13.8] } });
    expect(castle.rooms.find(({ id }) => id === 'room_1_courtyard')?.aabb).toEqual({ min: [-4.5, 0, -14], max: [4.5, 4, -4] });
    expect(castle.tunnels.find(({ id }) => id === 'tunnel_4_sw_s')).toEqual({
      id: 'tunnel_4_sw_s', storey: 4, aabb: { min: [-7.5, 12, 8.5], max: [-4.5, 12.9, 9.5] },
      connects: ['room_4_scullery', 'room_4_linen_cupboard'],
    });
    expect(castle.stairShafts.find(({ id }) => id === 'stair_shaft_west_north')).toMatchObject({
      axis: 'x', pivot: [-12, 4, -2], connections: [[1, 2], [2, 3]],
      landings: [{ storey: 1, roomId: 'room_1_west_foyer' }, { storey: 2 }, { storey: 3 }],
    });
    expect(castle.wallPhaseLinks).toContainEqual({
      id: 'wall_phase_room_1_west_foyer_room_1_grand_foyer',
      fromRoomId: 'room_1_west_foyer', toRoomId: 'room_1_grand_foyer',
      wallId: 'col_wall_1_gallery_west_b', position: [-6, 1.5, 2],
    });
    expect(castle.props.find(({ id }) => id === 'prop_heavy_3_n_bucket_stack'))
      .toMatchObject({ size: 'heavy', storey: 3, radius: 0.5, bumpLoudness: 75, position: [2.3, 8, -6.5] });
    expect(castle.props.some(({ size }) => size === 'small')).toBe(true);
    expect(castle.doors.map(({ doorId }) => doorId)).toEqual(['door_1', 'door_2']);
    expect([castle.faucetSocket.storey, castle.bridgeSite.storey]).toEqual([1, 1]);
    expect(castle.cells).toHaveLength(10);
  });

  it('serializes to the same data', () => {
    const castle = exportNodes(blockoutNodes());
    expect(JSON.parse(serializeCastle(castle))).toEqual(castle);
  });

  it('applies parent transforms, and ignores unnamed visual nodes', () => {
    const plain = exportNodes(blockoutNodes());
    // Lower the whole castle, then raise it back with a parent that also turns it half way round.
    const turned = blockoutNodes().map((node) => ({
      ...node, translation: [-node.translation![0], node.translation![1] - 10, -node.translation![2]] as [number, number, number],
    }));
    const castle = exportNodes([
      { name: 'castle_root', translation: [0, 10, 0], rotation: [0, 1, 0, 0], children: turned },
      { name: 'decor_chandelier', box: { min: [-100, -100, -100], max: [100, 100, 100] } },
    ]);
    expect(castle.rooms).toEqual(plain.rooms);
    expect(castle.walls).toEqual(plain.walls);
  });

  it('measures a node by its visual children but not by nested contract nodes', () => {
    const castle = exportWith('room_1_courtyard', (room) => ({
      name: room.name, translation: room.translation!, children: [
        { name: 'floor_mesh', box: room.box! },
        { name: 'prop_small_1_loose_brick', translation: [0, -1.9, 0], box: { min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] } },
      ],
    }));
    expect(castle.rooms.find(({ id }) => id === 'room_1_courtyard')?.aabb).toEqual({ min: [-4.5, 0, -14], max: [4.5, 4, -4] });
    expect(castle.props.find(({ id }) => id === 'prop_small_1_loose_brick')?.position).toEqual([0, 0, -9]);
  });

  it('INV-05: rejects a tunnel taller than 0.9 m', () => {
    const issues = issuesOf(() => exportWith('tunnel_2_nw_n', (node) => ({
      ...node, box: { min: [-1.5, -0.45, -0.5], max: [1.5, 0.75, 0.5] },
    })));
    expect(issues).toContain('tunnel_2_nw_n: height 1.20m exceeds 0.9m (INV-05)');
  });

  it('INV-05: measures tunnel height after scaling', () => {
    expect(issuesOf(() => exportWith('tunnel_2_nw_n', (node) => ({ ...node, scale: [1, 1.5, 1] })))).toContain('INV-05');
  });

  it.each([
    'wall_phase_room_1_courtyard_tunnel_1_n_ne',
    'wall_phase_tunnel_1_n_ne_room_1_courtyard',
    'wall_phase_room_1_courtyard_tunnel_1_missing',
  ])('INV-05: rejects %s', (name) => {
    const issues = issuesOf(() => exportNodes([...blockoutNodes(), { name, translation: [4.5, 1, -9] }]));
    expect(issues).toContain(name);
    expect(issues).toContain('INV-05');
  });

  it('accepts short and Blender-suffixed wall-phase names, and rejects unknown rooms', () => {
    const castle = exportNodes([...blockoutNodes(), { name: 'wall_phase_courtyard_boiler_nook.001', translation: [6, 1, -9] }]);
    expect(castle.wallPhaseLinks.at(-1)).toMatchObject({ fromRoomId: 'room_1_courtyard', toRoomId: 'room_1_boiler_nook' });
    expect(issuesOf(() => exportNodes([...blockoutNodes(), { name: 'wall_phase_courtyard_narnia', translation: [6, 1, -9] }])))
      .toContain('do not match two existing rooms');
  });

  describe('wall-phase names with a __ separator', () => {
    it.each([
      'wall_phase_room_1_courtyard__room_1_boiler_nook',
      'wall_phase_courtyard__boiler_nook',
      'wall_phase_room_1_courtyard__room_1_boiler_nook.002',
    ])('splits %s', (name) => {
      const castle = exportNodes([...blockoutNodes(), { name, translation: [6, 1, -9] }]);
      expect(castle.wallPhaseLinks.at(-1))
        .toMatchObject({ id: name, fromRoomId: 'room_1_courtyard', toRoomId: 'room_1_boiler_nook' });
    });

    it('settles names that a single _ leaves ambiguous', () => {
      const courtyard = blockoutNodes().find(({ name }) => name === 'room_1_courtyard')!;
      const rooms = ['a', 'a_b', 'b_c', 'c'].map((id) => ({ ...courtyard, name: `room_1_${id}` }));
      const withLink = (name: string) => exportNodes([...blockoutNodes(), ...rooms, { name, translation: [6, 1, -9] }]);
      expect(issuesOf(() => withLink('wall_phase_a_b_c'))).toContain('endpoints are ambiguous');
      expect(withLink('wall_phase_a_b__c').wallPhaseLinks.at(-1)).toMatchObject({ fromRoomId: 'room_1_a_b', toRoomId: 'room_1_c' });
      expect(withLink('wall_phase_a__b_c').wallPhaseLinks.at(-1)).toMatchObject({ fromRoomId: 'room_1_a', toRoomId: 'room_1_b_c' });
    });

    it.each(['wall_phase_room_1_courtyard__tunnel_1_n_ne', 'wall_phase_room_1_courtyard__tunnel_1_missing'])(
      'INV-05: rejects %s', (name) => {
        const issues = issuesOf(() => exportNodes([...blockoutNodes(), { name, translation: [4.5, 1, -9] }]));
        expect(issues).toContain(name);
        expect(issues).toContain('INV-05');
      },
    );
  });

  describe('stair shaft extras.flights', () => {
    const shaftWith = (flights: unknown) =>
      exportWith('stair_shaft_center_north', (node) => ({ ...node, extras: { flights } }))
        .stairShafts.find(({ id }) => id === 'stair_shaft_center_north')!;

    it('takes precedence over the height of the shaft', () => {
      const shaft = shaftWith([
        { start: [-3, 4, -2], end: [3, 8, -2] },
        // Downwards, with float noise just below the floor.
        { start: [3, 15.99, -2], end: [-3, 11.99, -2] },
        { start: [3, 4, -2], end: [-3, 8, -2] },
      ]);
      expect(shaft.connections).toEqual([[2, 3], [4, 5]]);
      expect(shaft.landings.map(({ storey }) => storey)).toEqual([2, 3, 4, 5]);
      expect(shaft.aabb).toEqual({ min: [-3, 0, -2.8], max: [3, 16, -1.2] });
    });

    it.each([
      ['a missing end', [{ start: [0, 0, 0] }], 'extras.flights[0] needs start and end'],
      ['a null entry', [null], 'extras.flights[0] needs start and end'],
      ['not a list', 'up', 'extras.flights[0] needs start and end'],
      ['a level flight', [{ start: [0, 0, 0], end: [3, 1, 0] }], 'starts and ends on storey 1'],
      ['an empty list', [], 'spans fewer than two storey floors'],
    ])('reports %s', (_, flights, message) => {
      expect(issuesOf(() => shaftWith(flights))).toContain(message);
    });
  });

  describe('bridge_site marker without a mesh', () => {
    const bridgeWith = (edit: Partial<GlbNodeSpec>) =>
      exportWith('bridge_site', () => ({ name: 'bridge_site', translation: [0, 0, -12], ...edit })).bridgeSite;

    it('gets a small zone around its origin', () => {
      expect(bridgeWith({})).toEqual({ id: 'bridge_site', storey: 1, aabb: { min: [-1, 0, -13], max: [1, 2, -11] } });
    });

    it('uses extras.gapZ for its depth, in either order', () => {
      expect(bridgeWith({ extras: { gapZ: [-13.5, -10] } }).aabb).toEqual({ min: [-1, 0, -13.5], max: [1, 2, -10] });
      expect(bridgeWith({ extras: { gapZ: [-10, -13.5] } }).aabb).toEqual({ min: [-1, 0, -13.5], max: [1, 2, -10] });
    });

    it('prefers a mesh when there is one', () => {
      const box = { min: [-2, 0, -1], max: [2, 1, 1] } as const;
      expect(bridgeWith({ box, extras: { gapZ: [-13.5, -10] } }).aabb).toEqual({ min: [-2, 0, -13], max: [2, 1, -11] });
    });

    it('still has to be on storey 1, with a usable gapZ', () => {
      expect(issuesOf(() => bridgeWith({ translation: [0, 4, -12] }))).toContain('bridge_site: must be on storey 1');
      expect(issuesOf(() => bridgeWith({ extras: { gapZ: 3 } }))).toContain('extras.gapZ must be two different numbers');
    });
  });

  it.each(['faucet_socket', 'bridge_site'])('rejects %s off storey 1, or missing', (name) => {
    const raised = issuesOf(() => exportWith(name, (node) => ({
      ...node, translation: [node.translation![0], node.translation![1] + 4, node.translation![2]],
    })));
    expect(raised).toContain(`${name}: must be on storey 1 but is on storey 2`);
    expect(issuesOf(() => exportWith(name, () => null))).toContain(`${name}: expected exactly one node, found 0`);
  });

  it('rejects names that nearly match the contract', () => {
    expect(issuesOf(() => exportNodes([...blockoutNodes(), { name: 'tunnel_9_x', box: { min: [0, 0, 0], max: [1, 0.5, 1] } }])))
      .toContain('tunnel_9_x: uses a reserved prefix');
  });

  it('reports every problem at once', () => {
    const nodes = blockoutNodes().filter(({ name }) => name !== 'door_faucet_2' && !name.startsWith('cell_'));
    const issues = issuesOf(() => exportNodes(nodes));
    expect(issues).toContain('door_faucet_2');
    expect(issues).toContain('cell_<id>');
  });
});

describe('readGlbNodes', () => {
  const unitBox = { min: [0, 0, 0], max: [1, 2, 3] } as const;

  it('composes rotation, scale and matrix transforms', () => {
    const half = Math.SQRT1_2;
    const [parent] = readGlbNodes(writeGlb([{
      name: 'parent', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1],
      children: [{ name: 'child', rotation: [0, half, 0, half], scale: [2, 1, 1], box: unitBox }],
    }]));
    // A quarter turn about Y takes +X to -Z and +Z to +X.
    const bounds = parent!.children[0]!.meshBounds!;
    bounds.min.forEach((value, axis) => expect(value).toBeCloseTo([10, 0, -2][axis]!));
    bounds.max.forEach((value, axis) => expect(value).toBeCloseTo([13, 2, 0][axis]!));
  });

  it('exposes extras only where the node has them', () => {
    const [plain, tagged] = readGlbNodes(writeGlb([{ name: 'a' }, { name: 'b', extras: { gapZ: [1, 2] } }]));
    expect(plain).not.toHaveProperty('extras');
    expect(tagged!.extras).toEqual({ gapZ: [1, 2] });
  });

  it('falls back to accessor min/max when vertices are compressed', () => {
    const glb = writeGlb([{ name: 'a', box: unitBox }]);
    const text = new TextDecoder().decode(glb);
    // Same length, so the chunk sizes stay valid: the accessor no longer names a buffer view.
    const patched = new Uint8Array(glb);
    patched.set(new TextEncoder().encode('"bufferXxxx":1'), text.indexOf('"bufferView":1'));
    expect(readGlbNodes(patched)[0]!.meshBounds).toEqual({ min: [0, 0, 0], max: [1, 2, 3] });
  });

  it('reads a Uint8Array that starts part-way into its buffer', () => {
    const glb = writeGlb([{ name: 'a', box: unitBox }]);
    const shifted = new Uint8Array(glb.length + 3);
    shifted.set(glb, 3);
    expect(readGlbNodes(shifted.subarray(3))[0]!.meshBounds).toEqual({ min: [0, 0, 0], max: [1, 2, 3] });
  });

  it('rejects files that are not valid .glb', () => {
    expect(() => readGlbNodes(new Uint8Array(64))).toThrow('not a .glb file');
    expect(() => readGlbNodes(writeGlb([{ name: 'a', box: unitBox }]).subarray(0, 200))).toThrow('truncated');
  });
});

describe('castle-data.json', () => {
  it('starts survivors on open floor, apart from each other', async () => {
    const castle = JSON.parse(await readFile(CASTLE_DATA_PATH, 'utf8')) as CastleData;
    const obstacles = [castle.walls, castle.tunnels, castle.stairShafts, castle.props, castle.doors, castle.cells, [castle.bridgeSite]].flat();
    for (const { storey, position: [x, y, z] } of castle.spawns.players) {
      for (const { id, aabb: { min, max } } of obstacles) {
        if (min[1] >= y + 1.8 || max[1] <= y + 0.05) continue;
        const distance = Math.hypot(Math.max(min[0] - x, x - max[0], 0), Math.max(min[2] - z, z - max[2], 0));
        expect(distance, `[${x}, ${y}, ${z}] to ${id}`).toBeGreaterThanOrEqual(1.5);
      }
      const others = castle.spawns.players.filter((other) => other.storey === storey && other.position.join() !== [x, y, z].join());
      expect(others).toHaveLength(MAX_PLAYERS - 1);
      for (const { position } of others) expect(Math.hypot(position[0] - x, position[2] - z)).toBeGreaterThan(2);
    }
  });

  it('INV-10: is exactly what castle-visual.glb exports to', async () => {
    const glb = await readFile(join(import.meta.dirname, '../../../apps/client/public/assets/castle-visual.glb'));
    const committed = await readFile(CASTLE_DATA_PATH, 'utf8');
    expect(committed === serializeCastle(exportCastleFromGlb(glb)), 'run `npm run export-castle` again').toBe(true);
  });
});

describe('export-castle command', () => {
  const run = (script: string) => (...args: string[]) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '../src', script), ...args]);
  const runCli = run('exportCastle.ts');
  const runBlockout = run('blockoutCastle.ts');

  it('exits non-zero and leaves castle-data.json alone when the .glb is invalid', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'castle-'));
    try {
      const before = await readFile(CASTLE_DATA_PATH, 'utf8');
      const path = join(directory, 'bad.glb');
      await writeFile(path, writeGlb(blockoutNodes().filter(({ name }) => name !== 'bridge_site')));
      await expect(runCli(path)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('bridge_site') });
      await expect(runCli()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Usage') });
      expect(await readFile(CASTLE_DATA_PATH, 'utf8')).toBe(before);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it('writes the blockout where it is told to, but never over castle-data.json', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'castle-'));
    try {
      const before = await readFile(CASTLE_DATA_PATH, 'utf8');
      const path = join(directory, 'blockout.json');
      await runBlockout(path);
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(exportNodes(blockoutNodes()));
      for (const args of [[], [CASTLE_DATA_PATH]]) {
        await expect(runBlockout(...args)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Usage') });
      }
      expect(await readFile(CASTLE_DATA_PATH, 'utf8')).toBe(before);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
