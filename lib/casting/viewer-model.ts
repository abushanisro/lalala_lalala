export type Xyz = readonly [number, number, number];

export function toGlbFrame([x, y, z]: Xyz): [number, number, number] {
  return [x / 1000, z / 1000, -y / 1000];
}

export function lineSegments(
  polylines: ReadonlyArray<ReadonlyArray<Xyz>>,
  closed = false,
): Float32Array {
  const out: number[] = [];
  for (const line of polylines) {
    const pts = line.filter((p) => p.length === 3 && p.every(Number.isFinite));
    const n = closed && pts.length > 2 ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++)
      out.push(...toGlbFrame(pts[i]!), ...toGlbFrame(pts[(i + 1) % pts.length]!));
  }
  return Float32Array.from(out);
}

export function primitivesOfFaces(
  glbFaces: readonly number[],
  faces: readonly number[],
): number[] {
  const wanted = new Set(faces);
  const out: number[] = [];
  glbFaces.forEach((face, primitive) => {
    if (wanted.has(face)) out.push(primitive);
  });
  return out;
}

export function glbMatchesFaces(meshCount: number, glbFaces: readonly number[]): boolean {
  return glbFaces.length > 0 && meshCount === glbFaces.length;
}
