// The triangles of a stored mesh file, as one flat array of corner coordinates (nine numbers per triangle). Three formats are
// stored as a part's model: binary STL (what the CAD engine writes), ASCII STL and OBJ (what people upload). The bytes are an
// upload or made from one, so nothing here trusts a count or an index it reads.

/** Why a file could not be read as a mesh; the message is fit to show. */
export class MeshError extends Error {}

/** More than this is not drawn: the picture would not show more, and the buffers would not fit a small server. */
export const MAX_TRIANGLES = 5_000_000;

const STL_HEADER_BYTES = 84;
const STL_TRIANGLE_BYTES = 50;

function tooDetailed(count: number): MeshError {
  return new MeshError(`The model has ${count.toLocaleString('en-US')} triangles, more than a picture can be drawn from.`);
}

/** A binary STL: an 80-byte header, a triangle count, then 50 bytes a triangle (a normal, three corners, two spare bytes). */
function readBinaryStl(bytes: Uint8Array, count: number): Float32Array {
  if (count > MAX_TRIANGLES) throw tooDetailed(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const corners = new Float32Array(count * 9);
  for (let t = 0, at = STL_HEADER_BYTES + 12, out = 0; t < count; t++, at += STL_TRIANGLE_BYTES) {
    for (let k = 0; k < 9; k++) corners[out++] = view.getFloat32(at + k * 4, true);
  }
  return corners;
}

/** The numbers of every line that starts with `keyword`, three a line. */
function lineNumbers(text: string, keyword: string, onLine: (x: number, y: number, z: number) => void): void {
  const pattern = new RegExp(`^[ \\t]*${keyword}[ \\t]+(\\S+)[ \\t]+(\\S+)[ \\t]+(\\S+)`, 'gm');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) onLine(Number(match[1]), Number(match[2]), Number(match[3]));
}

function readAsciiStl(text: string): Float32Array {
  const values: number[] = [];
  lineNumbers(text, 'vertex', (x, y, z) => {
    if (values.length >= MAX_TRIANGLES * 9) throw tooDetailed(MAX_TRIANGLES + 1);
    values.push(x, y, z);
  });
  return Float32Array.from(values.slice(0, values.length - (values.length % 9)));
}

function readObj(text: string): Float32Array {
  const points: number[] = [];
  lineNumbers(text, 'v', (x, y, z) => { points.push(x, y, z); });
  const pointCount = points.length / 3;
  const values: number[] = [];
  const face = /^[ \t]*f[ \t]+(.+)$/gm;
  for (let match = face.exec(text); match; match = face.exec(text)) {
    // "7/1/3" names a point, its texture point and its normal; a negative number counts back from the last point read.
    const corners = match[1].trim().split(/\s+/).map((entry) => {
      const index = Number.parseInt(entry, 10);
      return index < 0 ? pointCount + index : index - 1;
    });
    if (corners.some((index) => !Number.isInteger(index) || index < 0 || index >= pointCount)) continue;
    // a face of more than three corners is a fan of triangles around its first corner
    for (let k = 1; k + 1 < corners.length; k++) {
      if (values.length >= MAX_TRIANGLES * 9) throw tooDetailed(MAX_TRIANGLES + 1);
      for (const index of [corners[0], corners[k], corners[k + 1]]) values.push(points[index * 3], points[index * 3 + 1], points[index * 3 + 2]);
    }
  }
  return Float32Array.from(values);
}

/**
 * The file's triangles. `name` decides OBJ; an STL is binary when its length is exactly what its own triangle count says (an ASCII
 * STL can never be: it starts with the word "solid"), and ASCII otherwise. Throws MeshError for a file with no triangle in it.
 */
export function readMesh(name: string, bytes: Uint8Array): Float32Array {
  const isObj = /\.obj$/i.test(name);
  let corners: Float32Array;
  if (isObj) {
    corners = readObj(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'));
  } else {
    const count = bytes.byteLength >= STL_HEADER_BYTES ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) : 0;
    const binary = count > 0 && STL_HEADER_BYTES + count * STL_TRIANGLE_BYTES === bytes.byteLength;
    corners = binary ? readBinaryStl(bytes, count) : readAsciiStl(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'));
  }
  if (corners.length === 0) throw new MeshError('The model file holds no triangles.');
  return corners;
}
