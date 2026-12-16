/** Minimal glTF 2.0 binary reader: node names, world transforms and world-space bounding boxes. */

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GlbNode {
  name: string;
  /** World position of the node origin. */
  origin: [number, number, number];
  /** World-space bounds of this node's own mesh, or null if it has none. */
  meshBounds: Box | null;
  /** Custom data exactly as authored. Node transforms are not applied to it. */
  extras?: Record<string, unknown>;
  children: GlbNode[];
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  sparse?: unknown;
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extras?: unknown;
}

interface Gltf {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors?: GltfAccessor[];
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ byteLength: number; uri?: string }>;
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const FLOAT32 = 5126;
/** Divisors that turn normalized integer components into -1..1 or 0..1. */
const NORMALIZED_RANGE: Readonly<Record<number, number>> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

/** Column-major 4x4, as in glTF. */
type Matrix = readonly number[];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Matrix, b: Matrix): Matrix {
  return Array.from({ length: 16 }, (_, index) => {
    const column = Math.floor(index / 4) * 4;
    const row = index % 4;
    return a[row]! * b[column]! + a[row + 4]! * b[column + 1]! + a[row + 8]! * b[column + 2]! + a[row + 12]! * b[column + 3]!;
  });
}

function localMatrix(node: GltfNode): Matrix {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = (node.translation ?? [0, 0, 0]) as [number, number, number];
  const [x, y, z, w] = (node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number];
  const [sx, sy, sz] = (node.scale ?? [1, 1, 1]) as [number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transform(m: Matrix, [x, y, z]: readonly [number, number, number]): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

export function mergeBoxes(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  const pick = (end: 'min' | 'max', axis: number): number =>
    boxes.reduce((value, box) => Math[end](value, box[end][axis]!), end === 'min' ? Infinity : -Infinity);
  return {
    min: [pick('min', 0), pick('min', 1), pick('min', 2)],
    max: [pick('max', 0), pick('max', 1), pick('max', 2)],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function splitChunks(glb: Uint8Array): { gltf: Gltf; bin: DataView | null } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a .glb file');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`unsupported glTF version ${version}`);
  const length = view.getUint32(8, true);
  if (length > glb.byteLength) throw new Error(`truncated .glb: header says ${length} bytes, got ${glb.byteLength}`);

  let gltf: Gltf | null = null;
  let bin: DataView | null = null;
  let offset = 12;
  while (offset + 8 <= length) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + chunkLength > length) throw new Error('truncated .glb: a chunk runs past the end of the file');
    if (chunkType === CHUNK_JSON && gltf === null) {
      gltf = JSON.parse(new TextDecoder().decode(glb.subarray(start, start + chunkLength))) as Gltf;
    } else if (chunkType === CHUNK_BIN && bin === null) {
      bin = new DataView(glb.buffer, glb.byteOffset + start, chunkLength);
    }
    offset = start + chunkLength;
  }
  if (gltf === null) throw new Error('.glb has no JSON chunk');
  return { gltf, bin };
}

/**
 * Local-space points whose world bounds equal the world bounds of the primitive. Uses the real
 * vertices when they are plain floats in the BIN chunk. Otherwise (Draco, sparse, quantized or
 * external data) it uses the corners of the accessor's min/max, which is exact for boxes and for
 * quarter-turn rotations.
 */
function positionPoints(gltf: Gltf, bin: DataView | null, accessorIndex: number): Array<[number, number, number]> {
  const accessor = gltf.accessors?.[accessorIndex];
  if (!accessor || accessor.type !== 'VEC3') throw new Error(`POSITION accessor ${accessorIndex} is missing or not VEC3`);
  const bufferView = accessor.bufferView === undefined ? undefined : gltf.bufferViews?.[accessor.bufferView];
  const isEmbedded = bufferView?.buffer === 0 && gltf.buffers?.[0]?.uri === undefined;

  if (bin && bufferView && isEmbedded && accessor.componentType === FLOAT32 && !accessor.sparse) {
    const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = bufferView.byteStride ?? 12;
    if (start + (accessor.count - 1) * stride + 12 > bin.byteLength) {
      throw new Error(`POSITION accessor ${accessorIndex} runs past the end of the BIN chunk`);
    }
    return Array.from({ length: accessor.count }, (_, index) => {
      const at = start + index * stride;
      return [bin.getFloat32(at, true), bin.getFloat32(at + 4, true), bin.getFloat32(at + 8, true)];
    });
  }

  if (accessor.min?.length !== 3 || accessor.max?.length !== 3) {
    throw new Error(`POSITION accessor ${accessorIndex} has neither readable vertices nor min/max`);
  }
  const divisor = accessor.normalized ? NORMALIZED_RANGE[accessor.componentType] ?? 1 : 1;
  const ends = [accessor.min, accessor.max].map((end) => end.map((value) => value / divisor));
  return Array.from({ length: 8 }, (_, corner) =>
    [ends[corner & 1]![0]!, ends[(corner >> 1) & 1]![1]!, ends[(corner >> 2) & 1]![2]!]);
}

function meshWorldBounds(gltf: Gltf, bin: DataView | null, meshIndex: number, world: Matrix): Box | null {
  const boxes: Box[] = [];
  for (const { attributes } of gltf.meshes?.[meshIndex]?.primitives ?? []) {
    if (attributes.POSITION === undefined) continue;
    const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const point of positionPoints(gltf, bin, attributes.POSITION)) {
      transform(world, point).forEach((value, axis) => {
        box.min[axis] = Math.min(box.min[axis]!, value);
        box.max[axis] = Math.max(box.max[axis]!, value);
      });
    }
    boxes.push(box);
  }
  return mergeBoxes(boxes);
}

/** Reads the node tree of the default scene with all transforms applied. */
export function readGlbNodes(glb: Uint8Array): GlbNode[] {
  const { gltf, bin } = splitChunks(glb);
  const nodes = gltf.nodes ?? [];
  const visited = new Set<number>();

  const visit = (index: number, parent: Matrix): GlbNode => {
    const node = nodes[index];
    if (!node) throw new Error(`glTF refers to missing node ${index}`);
    if (visited.has(index)) throw new Error(`glTF node ${index} appears more than once in the hierarchy`);
    visited.add(index);
    const world = multiply(parent, localMatrix(node));
    return {
      name: node.name ?? '',
      origin: transform(world, [0, 0, 0]),
      meshBounds: node.mesh === undefined ? null : meshWorldBounds(gltf, bin, node.mesh, world),
      ...(isRecord(node.extras) ? { extras: node.extras } : {}),
      children: (node.children ?? []).map((child) => visit(child, world)),
    };
  };

  const childIndices = new Set(nodes.flatMap((node) => node.children ?? []));
  const roots = gltf.scenes?.[gltf.scene ?? 0]?.nodes
    ?? nodes.map((_, index) => index).filter((index) => !childIndices.has(index));
  return roots.map((index) => visit(index, IDENTITY));
}
