import type { Xyz } from '@/lib/casting/viewer-model';

export interface SandGatingLayout {
  sprueDiameterMm: number;
  sprueHeightMm: number;
  wellDiameterMm: number;
  wellDepthMm: number;
  runnerWidthMm: number;
  runnerHeightMm: number;
  runnerLengthMm: number;
  ingates: number;
  ingateWidthMm: number;
  ingateHeightMm: number;
  ingateLengthMm: number;
  risers: number;
  riserDiameterMm: number;
  riserHeightMm: number;
}

export type GatingSolid =
  | { name: string; box: { min: Xyz; max: Xyz } }
  | {
      name: string;
      cylinder: { base: Xyz; axis: 0 | 1 | 2; radius: number; length: number };
    };

export function gatingSolids(
  g: SandGatingLayout,
  min: Xyz,
  max: Xyz,
  drawAxis: 'x' | 'y' | 'z',
  partingHeight: number | null,
): GatingSolid[] {
  const a = ['x', 'y', 'z'].indexOf(drawAxis) as 0 | 1 | 2;
  const [u, v] = ([0, 1, 2] as const).filter((i) => i !== a);
  const [l, w] = max[u!] - min[u!] >= max[v!] - min[v!] ? [u!, v!] : [v!, u!];
  const h = partingHeight ?? (min[a] + max[a]) / 2;
  const at = (along: number, across: number, up: number): Xyz => {
    const p: [number, number, number] = [0, 0, 0];
    p[l] = along;
    p[w] = across;
    p[a] = up;
    return p;
  };
  const box = (name: string, lo: Xyz, hi: Xyz): GatingSolid => ({
    name,
    box: { min: lo, max: hi },
  });
  const li = g.ingateLengthMm;
  const length = max[l] - min[l];
  const runnerStart = min[l] - li;
  const runnerMiddle = max[w] + li + g.runnerWidthMm / 2;
  const sprueAt = runnerStart + g.sprueDiameterMm / 2;
  const along = (k: number, n: number) => min[l] + ((k + 0.5) * length) / n;
  return [
    box(
      'Runner',
      at(runnerStart, max[w] + li, h - g.runnerHeightMm),
      at(max[l], max[w] + li + g.runnerWidthMm, h),
    ),
    ...Array.from({ length: g.ingates }, (_, k) =>
      box(
        `Ingate ${k + 1}`,
        at(along(k, g.ingates) - g.ingateWidthMm / 2, max[w], h - g.ingateHeightMm),
        at(along(k, g.ingates) + g.ingateWidthMm / 2, max[w] + li, h),
      ),
    ),
    {
      name: 'Sprue',
      cylinder: {
        base: at(sprueAt, runnerMiddle, h),
        axis: a,
        radius: g.sprueDiameterMm / 2,
        length: g.sprueHeightMm,
      },
    },
    {
      name: 'Sprue well',
      cylinder: {
        base: at(sprueAt, runnerMiddle, h - g.wellDepthMm),
        axis: a,
        radius: g.wellDiameterMm / 2,
        length: g.wellDepthMm,
      },
    },
    ...Array.from({ length: g.risers }, (_, k): GatingSolid => ({
      name: `Riser ${k + 1}`,
      cylinder: {
        base: at(along(k, g.risers), (min[w] + max[w]) / 2, max[a]),
        axis: a,
        radius: g.riserDiameterMm / 2,
        length: g.riserHeightMm,
      },
    })),
  ];
}

export type GlbShape =
  | { name: string; kind: 'box'; center: Xyz; size: Xyz }
  | {
      name: string;
      kind: 'cylinder';
      center: Xyz;
      direction: Xyz;
      radius: number;
      length: number;
    };

const AXIS_IN_GLB: readonly Xyz[] = [
  [1, 0, 0],
  [0, 0, -1],
  [0, 1, 0],
];

export function toGlbShape(solid: GatingSolid): GlbShape {
  if ('box' in solid) {
    const [x0, y0, z0] = solid.box.min;
    const [x1, y1, z1] = solid.box.max;
    const lo: Xyz = [x0 / 1000, z0 / 1000, -y1 / 1000];
    const hi: Xyz = [x1 / 1000, z1 / 1000, -y0 / 1000];
    return {
      name: solid.name,
      kind: 'box',
      center: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2],
      size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]],
    };
  }
  const { base, axis, radius, length } = solid.cylinder;
  const direction = AXIS_IN_GLB[axis]!;
  const [bx, by, bz] = base;
  const start: Xyz = [bx / 1000, bz / 1000, -by / 1000];
  const half = length / 2 / 1000;
  return {
    name: solid.name,
    kind: 'cylinder',
    center: [
      start[0] + direction[0] * half,
      start[1] + direction[1] * half,
      start[2] + direction[2] * half,
    ],
    direction,
    radius: radius / 1000,
    length: length / 1000,
  };
}
