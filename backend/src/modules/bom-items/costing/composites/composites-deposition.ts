export interface DepositionHead {
  bandMm: number;
  unitMm: number;
  laydownMmPerS: number;
  accelMmPerS2: number;
  courseEndS: number;
  turnaroundS: number;
  minCourseMm: number;
}

export interface PlyCourses {
  angleDeg: number;
  courses: number;
  courseMm: number;
  courseLengthsMm: number[];
  laidAreaMm2: number;
  layingS: number;
  courseEndS: number;
  turnaroundS: number;
  sec: number;
}

function chord(
  halfL: number,
  halfW: number,
  ux: number,
  uy: number,
  offset: number,
): number {
  const px = -uy * offset;
  const py = ux * offset;
  let lo = -Infinity;
  let hi = Infinity;
  for (const [p, d, h] of [
    [px, ux, halfL],
    [py, uy, halfW],
  ] as const) {
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(p) > h) return 0;
      continue;
    }
    const a = (-h - p) / d;
    const b = (h - p) / d;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  return Math.max(0, hi - lo);
}

export function rampSeconds(lengthMm: number, speed: number, accel: number): number {
  if (!(lengthMm > 0)) return 0;
  if (!(accel > 0)) return lengthMm / speed;
  return lengthMm >= (speed * speed) / accel
    ? lengthMm / speed + speed / accel
    : 2 * Math.sqrt(lengthMm / accel);
}

export function plyCourses(
  lengthMm: number,
  widthMm: number,
  angleDeg: number,
  head: DepositionHead,
): PlyCourses {
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const halfL = lengthMm / 2;
  const halfW = widthMm / 2;
  const span = lengthMm * Math.abs(uy) + widthMm * Math.abs(ux);
  const courses = Math.max(1, Math.ceil(span / head.bandMm - 1e-9));
  const units = Math.max(1, Math.round(head.bandMm / head.unitMm));
  const unit = head.bandMm / units;
  const longestIn = (lo: number, hi: number, samples: number): number => {
    const a = Math.max(lo, -span / 2);
    const b = Math.min(hi, span / 2);
    if (!(b > a)) return 0;
    let best = 0;
    for (let k = 0; k <= samples; k++)
      best = Math.max(best, chord(halfL, halfW, ux, uy, a + ((b - a) * k) / samples));
    return best;
  };
  let courseMm = 0;
  const lengths: number[] = [];
  let laid = 0;
  let laying = 0;
  for (let c = 0; c < courses; c++) {
    const start = -span / 2 + c * head.bandMm;
    const travel = longestIn(start, start + head.bandMm, 32);
    if (!(travel > 0)) continue;
    const placed = Math.max(travel, head.minCourseMm);
    if (units === 1) laid += placed * head.bandMm;
    else
      for (let u = 0; u < units; u++) {
        const tow = longestIn(start + u * unit, start + (u + 1) * unit, 4);
        if (tow > 0) laid += Math.max(tow, head.minCourseMm) * unit;
      }
    courseMm += placed;
    lengths.push(placed);
    laying += rampSeconds(placed, head.laydownMmPerS, head.accelMmPerS2);
  }
  const ends = courses * head.courseEndS;
  const turns = Math.max(0, courses - 1) * head.turnaroundS;
  return {
    angleDeg,
    courses,
    courseMm,
    courseLengthsMm: lengths,
    laidAreaMm2: laid,
    layingS: laying,
    courseEndS: ends,
    turnaroundS: turns,
    sec: laying + ends + turns,
  };
}

export function firstOrderSeconds(extent: number, v0PerH: number, tauH: number): number {
  if (!(extent > 0)) return 0;
  return 3600 * Math.sqrt((extent / v0PerH) ** 2 + (2 * tauH * extent) / v0PerH);
}

export const QUASI_ISOTROPIC = [0, 45, -45, 90] as const;

const REMAINDER: readonly (readonly number[])[] = [[], [0], [0, 90], [0, 45, -45]];

export function plyAngles(count: number): number[] {
  const half = Math.ceil(count / 2);
  const whole = Math.floor(half / QUASI_ISOTROPIC.length);
  const lower = [
    ...Array.from({ length: whole }, () => QUASI_ISOTROPIC).flat(),
    ...(REMAINDER[half % QUASI_ISOTROPIC.length] ?? []),
  ];
  return [...lower, ...lower.slice(0, count - half).reverse()];
}
