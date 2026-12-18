type Vec = [number, number, number];
type OneSetupClass = '4_axis_mill' | '5_axis_mill';

export const ONE_SETUP_POSITION_MM = 0.05;
export const ONE_SETUP_MIN_FACES = 3;

export interface PositionTolerance {
  zoneMm: number;
  datums: string[];
  stated: string;
}

const FACE_DIRECTION: ReadonlyMap<string, Vec> = new Map<string, Vec>([
  ['top', [0, 0, 1]],
  ['bottom', [0, 0, -1]],
  ['front', [0, -1, 0]],
  ['back', [0, 1, 0]],
  ['left', [-1, 0, 0]],
  ['right', [1, 0, 0]],
]);

export function drawingFaceDirections(
  faces: readonly (string | null | undefined)[],
): Vec[] {
  return [...new Set(faces)].flatMap((f) => {
    const d = f ? FACE_DIRECTION.get(f) : undefined;
    return d ? [d] : [];
  });
}

export function drawingSetupApproaches(
  faces: readonly (string | null | undefined)[],
): { axis: Vec; principal: true }[] {
  return drawingFaceDirections(faces).map((axis) => ({ axis, principal: true as const }));
}

export function datumsOf(stated: string): string[] {
  const frame = stated.split('(')[0] ?? '';
  return [...frame.matchAll(/(?:^|[\s|])([A-Z])(?=$|[\s|(])/g)].flatMap((m) =>
    m.slice(1, 2),
  );
}

export function positionTolerancesOf(
  tolerances: readonly {
    characteristic?: string | null;
    bandMm?: number | null;
    stated: string;
    unsure?: boolean;
  }[],
): PositionTolerance[] {
  return tolerances.flatMap((t) =>
    t.characteristic === 'position' &&
    !t.unsure &&
    typeof t.bandMm === 'number' &&
    t.bandMm > 0
      ? [{ zoneMm: t.bandMm, datums: datumsOf(t.stated), stated: t.stated }]
      : [],
  );
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec): Vec | null => {
  const n = Math.hypot(...v);
  return n > 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};
const SQUARE = Math.sin((1 * Math.PI) / 180);

export function commonRotation(directions: readonly Vec[]): Vec | null {
  const pairs = directions.flatMap((a, i) =>
    directions.slice(i + 1).map((b) => [a, b] as const),
  );
  for (const [a, b] of pairs) {
    const axis = unit(cross(a, b));
    if (axis && directions.every((d) => Math.abs(dot(d, axis)) <= SQUARE)) return axis;
  }
  return null;
}

function distinct(directions: readonly Vec[]): Vec[] {
  const out: Vec[] = [];
  for (const d of directions) if (!out.some((o) => dot(o, d) >= 1 - 1e-6)) out.push(d);
  return out;
}

export function oneSetupRequirement(
  faces: readonly Vec[],
  tolerances: readonly PositionTolerance[],
): { required: OneSetupClass | null; reason: string } {
  const sides = distinct(faces);
  const held = tolerances
    .filter((t) => t.zoneMm <= ONE_SETUP_POSITION_MM + 1e-9 && t.datums.length > 0)
    .sort((a, b) => a.zoneMm - b.zoneMm);
  const finest = held.at(0);
  if (!finest || sides.length < ONE_SETUP_MIN_FACES) {
    return {
      required: null,
      reason: !finest
        ? `One-setup rule: no position tolerance of ${ONE_SETUP_POSITION_MM} mm or finer from datums, so the part may be re-clamped between its faces.`
        : `One-setup rule: features on ${sides.length} face${sides.length === 1 ? '' : 's'} only (fewer than ${ONE_SETUP_MIN_FACES}).`,
    };
  }
  const about = commonRotation(sides);
  const why =
    `features on ${sides.length} faces held to ${finest.stated.split('(')[0]?.trim() || `position ${finest.zoneMm} mm`} ` +
    `(${finest.zoneMm} mm from ${finest.datums.join(' ')}): made in one setup, as re-clamping a 3-axis mill between the faces loses that accuracy. ` +
    'The drawing does not say which face each callout is on, so its finest position tolerance is taken to hold the faces together.';
  return about
    ? {
        required: '4_axis_mill',
        reason: `One-setup rule: ${why} The faces all turn about one axis, so a 4-axis mill reaches them.`,
      }
    : {
        required: '5_axis_mill',
        reason: `One-setup rule: ${why} No one axis turns to all of them, so it needs a 5-axis mill.`,
      };
}

const RANK: Readonly<Record<string, number>> = {
  '3_axis_mill': 3,
  '4_axis_mill': 4,
  '5_axis_mill': 5,
};

export function higherMillClass<T extends string>(a: T | null, b: T | null): T | null {
  if (!a) return b;
  if (!b) return a;
  return (RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a;
}
