export function shoelaceAreaMm2(pts: number[][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (
      !a ||
      !b ||
      typeof a[0] !== 'number' ||
      typeof a[1] !== 'number' ||
      typeof b[0] !== 'number' ||
      typeof b[1] !== 'number'
    )
      continue;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2;
}

export function boundingBoxMm(pts: number[][]): {
  widthMm: number;
  lengthMm: number;
  minXMm: number;
  minYMm: number;
} {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of pts) {
    if (typeof p[0] === 'number' && typeof p[1] === 'number') {
      xs.push(p[0]);
      ys.push(p[1]);
    }
  }
  const minXMm = Math.min(...xs);
  const minYMm = Math.min(...ys);
  return {
    widthMm: Math.max(...xs) - minXMm,
    lengthMm: Math.max(...ys) - minYMm,
    minXMm,
    minYMm,
  };
}
