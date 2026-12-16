import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Storey } from '@dada-mistri/shared';
import { CASTLE_DATA_PATH, exportCastleFromGlb, writeCastleData } from './exportCastle.js';
import { writeGlb, type GlbNodeSpec } from './glbWriter.js';

/**
 * Simple generated castle, used as a fixture for the exporter. The game itself runs on the hand-made
 * castle-visual.glb (INV-10). This one is also built as a .glb and sent through the real exporter, so
 * it obeys the same contract.
 *
 * Every storey is a 3x3 grid. The middle row (w, c, e) is an open gallery with two stair shafts per
 * room. Rooms in the north (-Z) and south (+Z) rows are split by 3 m of solid masonry, which crawl
 * tunnels cut through.
 *
 *        x: -18      -7.5 -4.5      4.5 7.5       18
 *   z=-14    [   nw   ]###[    n     ]###[   ne   ]
 *   z=-4     [     w     ][     c     ][     e     ]
 *   z=4      [   sw   ]###[    s     ]###[   se   ]
 *   z=14
 */

type OuterSlot = 'nw' | 'n' | 'ne' | 'sw' | 's' | 'se';
type Slot = OuterSlot | 'w' | 'c' | 'e';
type TunnelSlot = 'nw_n' | 'n_ne' | 'sw_s' | 's_se';

interface StoreyPlan {
  rooms: Record<Slot, string>;
  /** Rooms with no doorway, reachable only through a tunnel. */
  hidden: OuterSlot[];
  tunnels: TunnelSlot[];
}

const PLANS: Record<Storey, StoreyPlan> = {
  1: {
    rooms: {
      nw: 'storage_alcove', n: 'courtyard', ne: 'boiler_nook',
      w: 'west_foyer', c: 'grand_foyer', e: 'east_foyer',
      sw: 'guard_room', s: 'cistern_hall', se: 'faucet_vault',
    },
    hidden: ['ne'],
    tunnels: ['n_ne', 'sw_s'],
  },
  2: {
    rooms: {
      nw: 'library', n: 'banquet_hall', ne: 'pantry',
      w: 'west_gallery', c: 'portrait_gallery', e: 'east_gallery',
      sw: 'bedchamber', s: 'secret_study', se: 'dressing_room',
    },
    hidden: ['s'],
    tunnels: ['nw_n', 'sw_s', 's_se'],
  },
  3: {
    rooms: {
      nw: 'timber_store', n: 'workshop', ne: 'blueprint_room',
      w: 'west_scaffold', c: 'mortar_floor', e: 'east_scaffold',
      sw: 'kiln_room', s: 'tool_hall', se: 'cement_store',
    },
    hidden: ['ne'],
    tunnels: ['n_ne', 'sw_s'],
  },
  4: {
    rooms: {
      nw: 'priest_hole', n: 'servants_hall', ne: 'laundry',
      w: 'west_passage', c: 'labyrinth', e: 'east_passage',
      sw: 'scullery', s: 'linen_cupboard', se: 'maids_quarters',
    },
    hidden: ['nw', 's'],
    tunnels: ['nw_n', 'n_ne', 'sw_s', 's_se'],
  },
  5: {
    rooms: {
      nw: 'dovecote', n: 'attic', ne: 'bell_loft',
      w: 'west_rafters', c: 'belfry', e: 'east_rafters',
      sw: 'trunk_room', s: 'counterweight_hall', se: 'gear_loft',
    },
    hidden: ['se'],
    tunnels: ['nw_n', 's_se'],
  },
};

const STOREY_HEIGHT = 4;
const HALF_WALL = 0.2;
const DOORWAY_WIDTH = 1.4;
const DOORWAY_HEIGHT = 2.4;
const TUNNEL_HEIGHT = 0.9;
const TUNNEL_HALF_WIDTH = 0.5;

type Range = readonly [number, number];

const COLUMNS: Record<'w' | 'c' | 'e', Range> = { w: [-18, -6], c: [-6, 6], e: [6, 18] };
const OUTER_COLUMNS: Record<'w' | 'c' | 'e', Range> = { w: [-18, -7.5], c: [-4.5, 4.5], e: [7.5, 18] };
const COLUMN_OF: Record<Slot, 'w' | 'c' | 'e'> = {
  nw: 'w', w: 'w', sw: 'w', n: 'c', c: 'c', s: 'c', ne: 'e', e: 'e', se: 'e',
};
const NORTH: Range = [-14, -4];
const MIDDLE: Range = [-4, 4];
const SOUTH: Range = [4, 14];
/** Doorways between a gallery and its outer room stand clear of the ends of the stair shafts. */
const DOORWAY_X: Record<'w' | 'c' | 'e', number> = { w: -16.5, c: 3.7, e: 16.5 };

/** Two shafts per gallery column. Their reach differs so that shifts change the routes. */
const SHAFTS: Array<{ id: string; column: 'w' | 'c' | 'e'; z: Range; storeys: readonly [Storey, Storey] }> = [
  { id: 'west_north', column: 'w', z: [-2.8, -1.2], storeys: [1, 3] },
  { id: 'west_south', column: 'w', z: [1.2, 2.8], storeys: [3, 5] },
  { id: 'center_north', column: 'c', z: [-2.8, -1.2], storeys: [1, 5] },
  { id: 'center_south', column: 'c', z: [1.2, 2.8], storeys: [1, 5] },
  { id: 'east_north', column: 'e', z: [-2.8, -1.2], storeys: [2, 4] },
  { id: 'east_south', column: 'e', z: [1.2, 2.8], storeys: [1, 5] },
];

function box(name: string, x: Range, y: Range, z: Range): GlbNodeSpec {
  const center: [number, number, number] = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2];
  const half = [(x[1] - x[0]) / 2, (y[1] - y[0]) / 2, (z[1] - z[0]) / 2] as const;
  return { name, translation: center, box: { min: [-half[0], -half[1], -half[2]], max: half } };
}

const middle = ([from, to]: Range): number => (from + to) / 2;

function buildStorey(storey: Storey): GlbNodeSpec[] {
  const plan = PLANS[storey];
  const nodes: GlbNodeSpec[] = [];
  const floor = (storey - 1) * STOREY_HEIGHT;
  const full: Range = [floor, floor + STOREY_HEIGHT];
  const above = (height: number): Range => [floor + height, floor + STOREY_HEIGHT];
  const roomName = (slot: Slot): string => `room_${storey}_${plan.rooms[slot]}`;
  const hasVault = storey === 1;

  const wall = (id: string, x: Range, y: Range, z: Range): void => {
    nodes.push(box(`col_wall_${storey}_${id}`, x, y, z));
  };
  /** A wall line with an optional doorway: two sides and a lintel. */
  const partition = (id: string, axis: 'x' | 'z', along: Range, at: number, doorway: number | null): void => {
    const across: Range = [at - HALF_WALL, at + HALF_WALL];
    const piece = (suffix: string, range: Range, y: Range): void =>
      wall(`${id}${suffix}`, axis === 'x' ? range : across, y, axis === 'x' ? across : range);
    if (doorway === null) {
      piece('', along, full);
      return;
    }
    const opening: Range = [doorway - DOORWAY_WIDTH / 2, doorway + DOORWAY_WIDTH / 2];
    piece('_a', [along[0], opening[0]], full);
    piece('_b', [opening[1], along[1]], full);
    piece('_lintel', opening, above(DOORWAY_HEIGHT));
  };

  // Outer shell, centred on the footprint edge.
  partition('outer_north', 'x', [-18, 18], -14, null);
  partition('outer_south', 'x', [-18, 18], 14, null);
  partition('outer_west', 'z', [-14, 14], -18, null);
  partition('outer_east', 'z', [-14, 14], 18, null);

  // Gallery row.
  partition('gallery_west', 'z', MIDDLE, -6, 0);
  partition('gallery_east', 'z', MIDDLE, 6, 0);
  for (const slot of ['w', 'c', 'e'] as const) nodes.push(box(roomName(slot), COLUMNS[slot], full, MIDDLE));

  // Outer rows.
  for (const slot of ['nw', 'n', 'ne', 'sw', 's', 'se'] as const) {
    const column = COLUMN_OF[slot];
    const isNorth = slot.startsWith('n');
    const z = isNorth ? NORTH : SOUTH;
    const x = OUTER_COLUMNS[column];
    partition(`${slot}_front`, 'x', COLUMNS[column], isNorth ? -4 : 4, plan.hidden.includes(slot) ? null : DOORWAY_X[column]);

    if (hasVault && slot === 'se') {
      // Both faucet doors: gallery -> antechamber (east half) -> vault (west half).
      nodes.push(box('room_1_antechamber', [12, 18], full, SOUTH), box(roomName(slot), [7.5, 12], full, SOUTH));
      partition('vault', 'z', SOUTH, 12, 9);
      const doorHeight: Range = [floor, floor + DOORWAY_HEIGHT];
      nodes.push(
        box('door_faucet_1', [15.8, 17.2], doorHeight, [3.9, 4.1]),
        box('door_faucet_2', [11.9, 12.1], doorHeight, [8.3, 9.7]),
        box('faucet_socket', [7.5, 7.8], [0.8, 1.1], [8.85, 9.15]),
      );
    } else {
      nodes.push(box(roomName(slot), x, full, z));
      const centerZ = middle(z);
      const smallX = x[0] + 2.2;
      const heavyX = x[1] - 2.2;
      nodes.push(
        box(`prop_small_${storey}_${slot}_stool`, [smallX - 0.2, smallX + 0.2], [floor, floor + 0.5], [centerZ - 2.7, centerZ - 2.3]),
        box(`prop_heavy_${storey}_${slot}_bucket_stack`, [heavyX - 0.5, heavyX + 0.5], [floor, floor + 1.2], [centerZ + 2, centerZ + 3]),
      );
    }
  }

  // Masonry between the outer rooms, cut by tunnels.
  const blocks: Record<TunnelSlot, { x: Range; z: Range }> = {
    nw_n: { x: [-7.5, -4.5], z: NORTH },
    n_ne: { x: [4.5, 7.5], z: NORTH },
    sw_s: { x: [-7.5, -4.5], z: SOUTH },
    s_se: { x: [4.5, 7.5], z: SOUTH },
  };
  for (const [slot, { x, z }] of Object.entries(blocks) as Array<[TunnelSlot, { x: Range; z: Range }]>) {
    if (!plan.tunnels.includes(slot)) {
      wall(`masonry_${slot}`, x, full, z);
      continue;
    }
    const bore: Range = [middle(z) - TUNNEL_HALF_WIDTH, middle(z) + TUNNEL_HALF_WIDTH];
    wall(`masonry_${slot}_a`, x, full, [z[0], bore[0]]);
    wall(`masonry_${slot}_b`, x, full, [bore[1], z[1]]);
    wall(`masonry_${slot}_top`, x, above(TUNNEL_HEIGHT), bore);
    nodes.push(box(`tunnel_${storey}_${slot}`, x, [floor, floor + TUNNEL_HEIGHT], bore));
  }

  // Wall-phase links both ways through every wall of the gallery row.
  const link = (from: string, to: string, x: number, z: number): void => {
    nodes.push(
      { name: `wall_phase_${from}_${to}`, translation: [x, floor + 1.5, z] },
      { name: `wall_phase_${to}_${from}`, translation: [x, floor + 1.5, z] },
    );
  };
  link(roomName('w'), roomName('c'), -6, 2);
  link(roomName('c'), roomName('e'), 6, 2);
  for (const slot of ['nw', 'n', 'ne', 'sw', 's', 'se'] as const) {
    const gallery = COLUMN_OF[slot];
    const outer = hasVault && slot === 'se' ? 'room_1_antechamber' : roomName(slot);
    const x = outer === 'room_1_antechamber' ? 14 : middle(OUTER_COLUMNS[gallery]);
    link(roomName(gallery), outer, x, slot.startsWith('n') ? -4 : 4);
  }
  if (hasVault) {
    link('room_1_antechamber', roomName('se'), 12, 12);
    nodes.push(box('bridge_site', [-2, 2], [0, 2], [-13.8, -10.8]));
  }

  // Capture cells in the south-west room.
  nodes.push(
    box(`cell_${storey}_a`, [-17.7, -15.7], [floor, floor + 2.5], [11.7, 13.7]),
    box(`cell_${storey}_b`, [-10.2, -8.2], [floor, floor + 2.5], [4.4, 6.4]),
  );
  return nodes;
}

/** Node specs for the whole blockout, as a flat list that tests can modify. */
export function blockoutNodes(): GlbNodeSpec[] {
  const shafts = SHAFTS.map(({ id, column, z, storeys }) => {
    const centerX = middle(COLUMNS[column]);
    return box(
      `stair_shaft_${id}`, [centerX - 3, centerX + 3],
      [(storeys[0] - 1) * STOREY_HEIGHT, (storeys[1] - 1) * STOREY_HEIGHT], z,
    );
  });
  return [...([1, 2, 3, 4, 5] as const).flatMap(buildStorey), ...shafts];
}

async function main(): Promise<void> {
  const path = process.argv[2] && resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2]);
  // INV-10: castle-data.json only ever comes from the hand-made castle.
  if (!path || path === CASTLE_DATA_PATH) {
    console.error('Usage: npm run export-castle:blockout -- <output.json>, anywhere but the real castle-data.json');
    process.exitCode = 1;
    return;
  }
  await writeCastleData(exportCastleFromGlb(writeGlb(blockoutNodes())), path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
