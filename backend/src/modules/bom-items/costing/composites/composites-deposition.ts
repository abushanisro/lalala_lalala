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

function segment(
  halfL: number,
  halfW: number,
  ux: number,
  uy: number,
  offset: number,
): { lo: number; hi: number } | null {
  const px = -uy * offset;
  const py = ux * offset;
  let lo = -Infinity;
  let hi = Infinity;
  for (const [p, d, h] of [
    [px, ux, halfL],
    [py, uy, halfW],
  ] as const) {
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(p) > h) return null;
      continue;
    }
    const a = (-h - p) / d;
    const b = (h - p) / d;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  return hi > lo ? { lo, hi } : null;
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
  const valid = [lengthMm, widthMm, head.bandMm, head.unitMm].every(
    (v) => Number.isFinite(v) && v > 0,
  );
  if (!valid)
    return {
      angleDeg,
      courses: 0,
      courseMm: 0,
      courseLengthsMm: [],
      laidAreaMm2: 0,
      layingS: 0,
      courseEndS: 0,
      turnaroundS: 0,
      sec: 0,
    };
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const halfL = lengthMm / 2;
  const halfW = widthMm / 2;
  const span = lengthMm * Math.abs(uy) + widthMm * Math.abs(ux);
  const courses = Math.max(1, Math.ceil(span / head.bandMm - 1e-9));
  const units = Math.max(1, Math.round(head.bandMm / head.unitMm));
  const unit = head.bandMm / units;
  const edge = span / 2;
  const samplesAcross = (lo: number, hi: number, samples: number) =>
    Array.from({ length: samples + 1 }, (_, k) => lo + ((hi - lo) * k) / samples);
  const chordAt = (offset: number): number => {
    const seg = segment(halfL, halfW, ux, uy, Math.min(edge, Math.max(-edge, offset)));
    return seg ? seg.hi - seg.lo : 0;
  };
  const extent = (lo: number, hi: number): number => {
    const a = Math.max(lo, -edge);
    const b = Math.min(hi, edge);
    if (!(b > a)) return 0;
    let first = Infinity;
    let last = -Infinity;
    for (const o of samplesAcross(a, b, 32)) {
      const seg = segment(halfL, halfW, ux, uy, o);
      if (!seg) continue;
      first = Math.min(first, seg.lo);
      last = Math.max(last, seg.hi);
    }
    return last > first ? last - first : 0;
  };
  let courseMm = 0;
  const lengths: number[] = [];
  let laid = 0;
  let laying = 0;
  for (let c = 0; c < courses; c++) {
    const start = -edge + c * head.bandMm;
    const travel = extent(start, start + head.bandMm);
    if (!(travel > 0)) continue;
    const placed = Math.max(travel, head.minCourseMm);
    let courseLaid = 0;
    if (units === 1) {
      const n = 64;
      const along = Array.from({ length: n }, (_, k) =>
        chordAt(start + ((k + 0.5) * head.bandMm) / n),
      );
      const mean = along.reduce((t, x) => t + x, 0) / n;
      courseLaid = Math.max(mean, head.minCourseMm) * head.bandMm;
    } else
      for (let u = 0; u < units; u++) {
        const lo = start + u * unit;
        if (!(lo < edge)) break;
        const tow = Math.max(...samplesAcross(lo, Math.min(lo + unit, edge), 4).map(chordAt));
        if (tow > 0) courseLaid += Math.max(tow, head.minCourseMm) * unit;
      }
    laid += courseLaid;
    courseMm += placed;
    lengths.push(courseLaid / head.bandMm);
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

const REMAINDER: readonly (readonly number[])[] = [[], [0], [0, 90], [45, -45, 0]];

export function plyAngles(count: number): number[] {
  const half = Math.ceil(count / 2);
  const whole = Math.floor(half / QUASI_ISOTROPIC.length);
  const lower = [
    ...Array.from({ length: whole }, () => QUASI_ISOTROPIC).flat(),
    ...(REMAINDER[half % QUASI_ISOTROPIC.length] ?? []),
  ];
  return [...lower, ...lower.slice(0, count - half).reverse()];
}
