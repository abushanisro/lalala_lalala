import type { FeatureNodeV2 } from '@/lib/types/manufacturing';

export interface PricedLine {
  process: string;
  machineName?: string | null;
  hourlyRate: number;
  featureBreakdown?:
    | readonly {
        name: string;
        timeSec: number;
        count: number;
        featureIds?: string[] | undefined;
      }[]
    | undefined;
}

export interface FeatureInstance {
  index: number;
  featureType: string;
  variant: string;
  diameterMm?: number;
  lengthMm?: number;
  widthMm?: number;
  heightMm?: number;
  depthMm?: number;
  depthToDiameter?: number;
  radiusMm?: number;
  areaMm2?: number;
  removedMm3?: number;
  cornerRadiusMm?: number;
  minWallMm?: number;
  widthConfined?: boolean;
  toolAxis?: string;
  thread?: string;
}

const positive = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
const present = (o: {
  [K in keyof FeatureInstance]: FeatureInstance[K] | undefined;
}): FeatureInstance =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as unknown as FeatureInstance;

export function featureInstances(features: readonly FeatureNodeV2[]): FeatureInstance[] {
  const rows: FeatureInstance[] = [];
  for (const f of features) {
    for (const occurrence of f.occurrences) {
      const o = occurrence as unknown as Record<string, unknown>;
      const [lengthMm, widthMm, heightMm] = (
        Array.isArray(o.extents_mm) ? (o.extents_mm as unknown[]) : []
      )
        .map(positive)
        .filter((v): v is number => v !== undefined)
        .sort((a, b) => b - a);
      const floorMm2 = lengthMm && widthMm ? lengthMm * widthMm : undefined;
      const removedMm3 = positive(o.material_removed_mm3);
      const depthMm =
        positive(o.depth_mm) ??
        (f.feature_type === 'PocketV2' && removedMm3 && floorMm2
          ? removedMm3 / floorMm2
          : undefined);
      const diameterMm = positive(o.diameter_mm) ?? positive(f.diameter_mm);
      rows.push(
        present({
          index: rows.length + 1,
          featureType: f.feature_type,
          variant: f.variant ?? 'default',
          diameterMm,
          lengthMm: positive(o.length_mm) ?? lengthMm,
          widthMm: positive(o.width_mm) ?? widthMm,
          heightMm,
          depthMm,
          depthToDiameter:
            positive(o.ld_ratio) ??
            (depthMm && diameterMm ? depthMm / diameterMm : undefined),
          radiusMm: positive(o.radius_mm),
          areaMm2: positive(o.area_mm2),
          removedMm3,
          cornerRadiusMm:
            typeof o.corner_radius_mm === 'number' && o.corner_radius_mm >= 0
              ? o.corner_radius_mm
              : undefined,
          minWallMm: positive(o.min_wall_mm),
          widthConfined:
            typeof o.width_confined === 'boolean' ? o.width_confined : undefined,
          toolAxis:
            Array.isArray(o.tool_axis) && o.tool_axis.length === 3
              ? `${(o.tool_axis as number[]).map((c) => Number(c.toFixed(2))).join(', ')}${o.tool_axis_bidirectional === true ? ' (either way)' : ''}`
              : undefined,
          thread: typeof o.spec === 'string' && o.spec ? o.spec : undefined,
        }),
      );
    }
  }
  return rows;
}

export interface OperationCost {
  process: string;
  machine: string | null;
  operation: string;
  count: number;
  timeSec: number;
  cost: number;
}

export function operationCosts(
  lines: readonly PricedLine[],
  featureIds?: readonly string[],
): OperationCost[] {
  const wanted = featureIds ? new Set(featureIds) : null;
  return lines
    .flatMap((l) =>
      (l.featureBreakdown ?? [])
        .filter((b) => !wanted || (b.featureIds ?? []).some((id) => wanted.has(id)))
        .map((b) => ({
          process: l.process,
          machine: l.machineName ?? null,
          operation: b.name,
          count: b.count,
          timeSec: b.timeSec,
          cost: (b.timeSec / 3600) * l.hourlyRate,
        })),
    )
    .sort((a, b) => b.timeSec - a.timeSec);
}

export interface CostDriver {
  group: 'Material removal' | 'Holes and threads' | 'Surfaces' | 'Edges';
  name: string;
  value: string;
  why: string;
}

const faces = (n: number) => `${n} ${n === 1 ? 'face' : 'faces'}`;
const round = (v: number, digits = 1) =>
  v.toLocaleString('en-US', { maximumFractionDigits: digits });

export function machiningCostDrivers(features: readonly FeatureNodeV2[]): CostDriver[] {
  const rows = featureInstances(features);
  const of = (type: string, variant?: string) =>
    rows.filter((r) => r.featureType === type && (!variant || r.variant === variant));
  const sum = (rs: FeatureInstance[], pick: (r: FeatureInstance) => number | undefined) =>
    rs.reduce((s, r) => s + (pick(r) ?? 0), 0);
  const min = (
    rs: FeatureInstance[],
    pick: (r: FeatureInstance) => number | undefined,
  ) => {
    const vs = rs.map(pick).filter((v): v is number => v !== undefined);
    return vs.length ? Math.min(...vs) : undefined;
  };
  const max = (
    rs: FeatureInstance[],
    pick: (r: FeatureInstance) => number | undefined,
  ) => {
    const vs = rs.map(pick).filter((v): v is number => v !== undefined);
    return vs.length ? Math.max(...vs) : undefined;
  };
  const out: CostDriver[] = [];
  const add = (
    group: CostDriver['group'],
    name: string,
    value: string | undefined,
    why: string,
  ) => {
    if (value) out.push({ group, name, value, why });
  };

  const removed = sum(rows, (r) => r.removedMm3);
  add(
    'Material removal',
    'Volume removed by features',
    removed > 0 ? `${round(removed / 1000)} cm³` : undefined,
    'Roughing time is this volume over the removal rate of the material.',
  );
  const pockets = of('PocketV2');
  add(
    'Material removal',
    'Pockets',
    pockets.length ? `${pockets.length}` : undefined,
    'Each is roughed, then its floor and walls are finished.',
  );
  const deepest = max(pockets, (r) => r.depthMm);
  add(
    'Material removal',
    'Deepest pocket',
    deepest ? `${round(deepest)} mm` : undefined,
    'Depth sets the wall area to finish and the reach of the cutter.',
  );
  const confined = pockets.filter((r) => r.widthConfined !== false);
  const narrowest = min(confined, (r) => r.widthMm);
  add(
    'Material removal',
    'Narrowest pocket',
    narrowest ? `${round(narrowest, 2)} mm` : undefined,
    'The cutter can be no wider than this; a small cutter feeds slowly.',
  );
  const reach = max(confined, (r) =>
    r.depthMm && r.widthMm ? r.depthMm / r.widthMm : undefined,
  );
  add(
    'Material removal',
    'Highest pocket depth to width',
    reach ? `${round(reach)} : 1` : undefined,
    'Above about 4 : 1 a pocket needs long-reach tooling or another process.',
  );

  const holes = [...of('SimpleHole'), ...of('MultiStepHole')];
  add(
    'Holes and threads',
    'Holes',
    holes.length ? `${holes.length}` : undefined,
    'Each is centre drilled and drilled; time grows with depth.',
  );
  const diameters = [
    ...new Set(
      holes.map((r) => r.diameterMm).filter((v): v is number => v !== undefined),
    ),
  ].sort((a, b) => a - b);
  add(
    'Holes and threads',
    'Hole diameters',
    diameters.length ? diameters.map((d) => `Ø${round(d, 2)}`).join(', ') : undefined,
    'Each diameter is a tool and a tool change.',
  );
  const ld = max(holes, (r) => r.depthToDiameter);
  add(
    'Holes and threads',
    'Deepest hole, depth to diameter',
    ld ? `${round(ld)} : 1` : undefined,
    'Above about 5 : 1 a hole needs peck drilling or gun drilling.',
  );
  const threads = holes.filter((r) => r.thread);
  const threadSizes = [...new Set(threads.flatMap((r) => (r.thread ? [r.thread] : [])))];
  add(
    'Holes and threads',
    'Tapped holes',
    threads.length ? `${threads.length} (${threadSizes.join(', ')})` : undefined,
    'Each is tapped after drilling; each thread size is a tool.',
  );

  const planar = sum(of('PlanarFace'), (r) => r.areaMm2);
  add(
    'Surfaces',
    'Planar faces to finish',
    planar > 0 ? `${faces(of('PlanarFace').length)}, ${round(planar, 0)} mm²` : undefined,
    'Finishing time is the area over the stepover, at the finishing feed.',
  );
  const walls = sum([...of('CurvedWall'), ...of('Cutout')], (r) => r.areaMm2);
  add(
    'Surfaces',
    'Walls to contour',
    walls > 0 ? `${round(walls, 0)} mm²` : undefined,
    'Followed with the side of the cutter, one step-down at a time.',
  );
  const freeForm = sum(of('CurvedSurface'), (r) => r.areaMm2);
  add(
    'Surfaces',
    'Free-form surface',
    freeForm > 0
      ? `${faces(of('CurvedSurface').length)}, ${round(freeForm, 0)} mm²`
      : undefined,
    'Cut with a ball cutter at a fine stepover: the slowest area to machine.',
  );

  const rounds = of('Edge', 'round');
  add(
    'Edges',
    'Rounded edges',
    rounds.length ? `${rounds.length}` : undefined,
    'Each is a pass with a corner-rounding cutter along its length.',
  );
  const grooves = [
    ...of('Slot', 'groove'),
    ...of('Slot', 'dovetail'),
    ...of('Ring', 'groove'),
  ];
  add(
    'Edges',
    'Grooves',
    grooves.length ? `${grooves.length}` : undefined,
    'Each is a pass with a form cutter.',
  );
  const slots = [...of('Slot', 'straight'), ...of('Slot', 'radial'), ...of('Keyway')];
  add(
    'Edges',
    'Slots and keyways',
    slots.length ? `${slots.length}` : undefined,
    'Milled at the full width of the cutter, or broached.',
  );
  return out;
}
