const fs = require('fs');
const path = require('path');

const outputPath = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist', 'qa-offset-cube.glb'));
const positions = new Float32Array([
  -1, -1, -1,  1, -1, -1,  1,  1, -1, -1,  1, -1,
  -1, -1,  1,  1, -1,  1,  1,  1,  1, -1,  1,  1
]);
const indices = new Uint16Array([
  0, 1, 2, 0, 2, 3,
  4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1,
  1, 5, 6, 1, 6, 2,
  2, 6, 7, 2, 7, 3,
  3, 7, 4, 3, 4, 0
]);

function pad4(buffer, fill = 0) {
  const remainder = buffer.length % 4;
  if (!remainder) return buffer;
  return Buffer.concat([buffer, Buffer.alloc(4 - remainder, fill)]);
}

const positionBytes = Buffer.from(positions.buffer);
const indexOffset = positionBytes.length;
const binaryChunk = pad4(Buffer.concat([positionBytes, Buffer.from(indices.buffer)]));
const quarterTurn = Math.PI / 8;
const document = {
  asset: { version: '2.0', generator: 'Blinker GLB centering regression fixture' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [
    {
      name: 'OffsetScaledRoot',
      translation: [80, 12, -60],
      rotation: [0, Math.sin(quarterTurn), 0, Math.cos(quarterTurn)],
      scale: [4, 2, 3],
      children: [1]
    },
    { name: 'OffsetCube', translation: [5, 1, -3], mesh: 0 }
  ],
  meshes: [{
    name: 'RegressionCube',
    primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }]
  }],
  materials: [{
    name: 'VisibleCyan',
    pbrMetallicRoughness: {
      baseColorFactor: [0.08, 0.72, 0.82, 1],
      metallicFactor: 0,
      roughnessFactor: 0.72
    }
  }],
  buffers: [{ byteLength: binaryChunk.length }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: positionBytes.length, target: 34962 },
    { buffer: 0, byteOffset: indexOffset, byteLength: indices.byteLength, target: 34963 }
  ],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: positions.length / 3,
      type: 'VEC3',
      min: [-1, -1, -1],
      max: [1, 1, 1]
    },
    {
      bufferView: 1,
      componentType: 5123,
      count: indices.length,
      type: 'SCALAR',
      min: [0],
      max: [7]
    }
  ]
};

const jsonChunk = pad4(Buffer.from(JSON.stringify(document), 'utf8'), 0x20);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binaryChunk.length, 8);
const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonChunk.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4);
const binaryHeader = Buffer.alloc(8);
binaryHeader.writeUInt32LE(binaryChunk.length, 0);
binaryHeader.writeUInt32LE(0x004e4942, 4);

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, Buffer.concat([header, jsonHeader, jsonChunk, binaryHeader, binaryChunk]));
console.log(outputPath);
