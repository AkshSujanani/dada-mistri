/** Writes box-only .glb files, for the blockout castle and for test fixtures. */

export interface GlbNodeSpec {
  name: string;
  /** Local-space box mesh. */
  box?: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
  extras?: Record<string, unknown>;
  children?: GlbNodeSpec[];
}

const BOX_INDICES = [
  0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
];

function paddedTo4(bytes: Uint8Array, filler: number): Uint8Array {
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4).fill(filler);
  padded.set(bytes);
  return padded;
}

export function writeGlb(roots: readonly GlbNodeSpec[]): Uint8Array {
  const nodes: object[] = [];
  const meshes: object[] = [];
  const positions: number[] = [];
  const positionAccessors: object[] = [];

  const addNode = (spec: GlbNodeSpec): number => {
    const { box, children, ...node } = spec;
    const index = nodes.push({}) - 1;
    let mesh: number | undefined;
    if (box) {
      for (let corner = 0; corner < 8; corner += 1) {
        for (const axis of [0, 1, 2]) positions.push(box[(corner >> axis) & 1 ? 'max' : 'min'][axis]!);
      }
      positionAccessors.push({
        bufferView: 1, byteOffset: positionAccessors.length * 96, componentType: 5126, count: 8, type: 'VEC3',
        min: box.min.map(Math.fround), max: box.max.map(Math.fround),
      });
      // Accessor 0 holds the shared indices.
      mesh = meshes.push({ primitives: [{ attributes: { POSITION: positionAccessors.length }, indices: 0 }] }) - 1;
    }
    nodes[index] = {
      ...node,
      ...(mesh === undefined ? {} : { mesh }),
      ...(children?.length ? { children: children.map(addNode) } : {}),
    };
    return index;
  };
  const sceneNodes = roots.map(addNode);

  const indexBytes = new Uint8Array(new Uint16Array(BOX_INDICES).buffer);
  const positionBytes = new Uint8Array(new Float32Array(positions).buffer);
  const bin = new Uint8Array(indexBytes.length + positionBytes.length);
  bin.set(indexBytes);
  bin.set(positionBytes, indexBytes.length);

  const json = paddedTo4(new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0', generator: 'dada-mistri map-exporter' },
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes,
    meshes,
    accessors: [
      { bufferView: 0, componentType: 5123, count: BOX_INDICES.length, type: 'SCALAR' },
      ...positionAccessors,
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: indexBytes.length, target: 34963 },
      { buffer: 0, byteOffset: indexBytes.length, byteLength: positionBytes.length, target: 34962 },
    ],
    buffers: [{ byteLength: bin.length }],
  })), 0x20);

  const glb = new Uint8Array(12 + 8 + json.length + 8 + bin.length);
  const view = new DataView(glb.buffer);
  [0x46546c67, 2, glb.length, json.length, 0x4e4f534a].forEach((value, index) => view.setUint32(index * 4, value, true));
  glb.set(json, 20);
  view.setUint32(20 + json.length, bin.length, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  glb.set(bin, 28 + json.length);
  return glb;
}
