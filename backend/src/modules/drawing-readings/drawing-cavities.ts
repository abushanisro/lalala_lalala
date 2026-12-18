import type { DrawingFeature, DrawingShape } from './drawing-reading';

type Axis = 'x' | 'y' | 'z';
const AXIS_OF: Partial<Record<NonNullable<DrawingFeature['face']>, Axis>> = {
  top: 'z',
  bottom: 'z',
  front: 'y',
  back: 'y',
  left: 'x',
  right: 'x',
};

export interface ThroughWall {
  depthMm: number;
  reason: string;
}

interface Cavity {
  index: number;
  axis: Axis;
  side: number;
  depth: number;
  label: string;
}

const n = (v: number): string =>
  Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));

function cavitiesOf(
  shape: Extract<DrawingShape, { kind: 'block' }>,
  features: readonly DrawingFeature[],
): Cavity[] {
  const thickness: Record<Axis, number> = {
    x: shape.lengthMm,
    y: shape.widthMm,
    z: shape.heightMm,
  };
  return features
    .flatMap((f, index): Cavity[] => {
      const axis = f.face ? AXIS_OF[f.face] : undefined;
      if (
        !axis ||
        !f.face ||
        f.through ||
        (f.kind !== 'bore' && f.kind !== 'pocket') ||
        f.lengthMm == null ||
        f.widthMm == null ||
        f.depthMm == null
      )
        return [];
      const side = Math.min(f.lengthMm, f.widthMm);
      const depth = Math.min(f.depthMm, thickness[axis]);
      if (!(side > 0 && depth > 0 && depth < thickness[axis])) return [];
      const label =
        f.kind === 'bore'
          ? `Ø${n(side)} bore`
          : `${n(Math.max(f.lengthMm, f.widthMm))} × ${n(side)} pocket`;
      return [
        {
          index,
          axis,
          side,
          depth,
          label: `${label} ${n(depth)} deep from the ${f.face}`,
        },
      ];
    })
    .sort((a, b) => b.side * b.side * b.depth - a.side * a.side * a.depth);
}

function wallTo(
  shape: Extract<DrawingShape, { kind: 'block' }>,
  cavities: readonly Cavity[],
  face: NonNullable<DrawingFeature['face']>,
  a: number,
  b: number,
  self?: number,
  reachCentre = false,
): ThroughWall | undefined {
  const axis = AXIS_OF[face];
  if (!axis) return undefined;
  const thickness: Record<Axis, number> = {
    x: shape.lengthMm,
    y: shape.widthMm,
    z: shape.heightMm,
  };
  for (const c of cavities) {
    if (c.index === self) continue;
    const along = c.axis === axis;
    if (reachCentre && !along && c.depth < thickness[c.axis] / 2) continue;
    const [p, q] = along
      ? [c.side, c.side]
      : [Math.max(c.side, c.depth), Math.min(c.side, c.depth)];
    if (a > p || b > q) continue;
    const wall = Number(
      (along ? thickness[axis] - c.depth : (thickness[axis] - c.side) / 2).toFixed(3),
    );
    const where = along
      ? `the ${n(Math.max(wall, 0))} mm floor under the ${c.label}`
      : `the ${n(Math.max(wall, 0))} mm wall to the ${c.label}`;
    return {
      depthMm: Math.max(wall, 0),
      reason:
        wall > 0
          ? `is cut through ${where}, not through the whole ${n(thickness[axis])} mm block: a through cut on a hollow part breaks into its cavity (the cavity and the feature taken centred on their faces).`
          : `lies inside the ${c.label}: it takes nothing more out (the cavity and the feature taken centred on their faces).`,
    };
  }
  return undefined;
}

export function throughWalls(
  shape: DrawingShape,
  features: readonly DrawingFeature[],
): Map<number, ThroughWall> {
  const out = new Map<number, ThroughWall>();
  if (shape.kind !== 'block') return out;

  const cavities = cavitiesOf(shape, features);
  features.forEach((f, index) => {
    if (
      !f.through ||
      !f.face ||
      !AXIS_OF[f.face] ||
      f.kind === 'other' ||
      f.lengthMm == null ||
      f.widthMm == null
    )
      return;
    const wall = wallTo(
      shape,
      cavities,
      f.face,
      Math.max(f.lengthMm, f.widthMm),
      Math.min(f.lengthMm, f.widthMm),
      index,
    );
    if (wall) out.set(index, wall);
  });
  return out;
}
