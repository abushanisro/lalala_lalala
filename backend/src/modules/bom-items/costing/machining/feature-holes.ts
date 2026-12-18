import { OFF_AXIS_MM } from './capability/live-tooling';

import type { FeatureOccurrenceRef } from './feature-occurrences';
import { unifiedThreadSize } from './thread-size';

export interface MachiningFeatureLike {
  type?: unknown;
  variant?: unknown;
  params?: Record<string, unknown> | null;
  face_ids?: unknown;
}

export type OccurrencesOf = (
  faceIds: readonly unknown[] | null | undefined,
) => FeatureOccurrenceRef[];

export interface HoleGroup {
  diameter_mm: number;
  count: number;
  depth_mm?: number;
  occurrences?: FeatureOccurrenceRef[];
}

export interface ThreadEntry {
  size: string;
  count: number;
  pitchMm?: number;
  depthMm?: number;
  isThrough?: boolean;
  occurrences?: FeatureOccurrenceRef[];
  liveCount?: number;
  drillMm?: number;
}

export interface ThreadInput {
  size?: string;
  spec?: string;
  count: number | string;
  pitchMm?: number;
  depthMm?: number;
  isThrough?: boolean;
  occurrences?: FeatureOccurrenceRef[];
  liveCount?: number;
}

export interface DrawnThread {
  size: string;
  count: number;
  pitchMm?: number;
  pitchStated?: boolean;
  threadKind?: 'internal' | 'external';
  toleranceClass?: string;
  lengthMm?: number;
}

export function drawingThreadsOf(drawingIntelligence: unknown): DrawnThread[] {
  const threads = (drawingIntelligence as { threads?: unknown } | null | undefined)
    ?.threads;
  return (Array.isArray(threads) ? threads : []).map((t: Record<string, unknown>) => {
    const kind = t?.threadKind;
    const cls = typeof t?.toleranceClass === 'string' ? t.toleranceClass.trim() : '';
    return {
      size: String(t?.size ?? t?.spec ?? '').trim(),
      count: Number(t?.count) || 1,
      ...(Number(t?.pitch) > 0 ? { pitchMm: Number(t.pitch) } : {}),
      ...(typeof t?.pitchStated === 'boolean' ? { pitchStated: t.pitchStated } : {}),
      ...(kind === 'internal' || kind === 'external' ? { threadKind: kind } : {}),
      ...(cls ? { toleranceClass: cls } : {}),
      ...(Number(t?.lengthMm) > 0 ? { lengthMm: Number(t.lengthMm) } : {}),
    };
  });
}

const DRILLED: ReadonlySet<string> = new Set([
  'through',
  'blind',
  'threaded',
  'cross',
  'pcd_pattern',
]);

const isPattern = (f: MachiningFeatureLike) => f.variant === 'pcd_pattern';
const holesOf = (f: MachiningFeatureLike) =>
  isPattern(f) ? Math.max(1, Number(f.params?.hole_count) || 1) : 1;
const faceIdsOf = (f: MachiningFeatureLike): readonly unknown[] | undefined =>
  Array.isArray(f.face_ids) ? f.face_ids : undefined;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export function holeGroupsOfFeatures(
  features: readonly MachiningFeatureLike[],
  occurrencesOf: OccurrencesOf,
): HoleGroup[] {
  const groups = new Map<number, HoleGroup>();
  for (const f of features) {
    if (f.type !== 'SimpleHole' || !DRILLED.has(String(f.variant))) continue;
    const diameter = Number(
      isPattern(f) ? f.params?.hole_diameter_mm : f.params?.diameter_mm,
    );
    if (!(diameter > 0)) continue;
    const key = Math.round(diameter * 10) / 10;
    const depth = Number(f.params?.depth_mm);
    const g = groups.get(key) ?? { diameter_mm: key, count: 0 };
    g.count += holesOf(f);
    if (depth > 0) g.depth_mm = Math.max(g.depth_mm ?? 0, depth);
    const occ = occurrencesOf(faceIdsOf(f));
    if (occ.length > 0) {
      const into = g.occurrences ?? (g.occurrences = []);
      for (const o of occ) into.push(o);
    }
    groups.set(key, g);
  }
  return [...groups.values()];
}

const isTappedCross = (f: MachiningFeatureLike) =>
  f.variant === 'cross' && text(f.params?.spec) !== '';

export function tappedHolesOfFeatures(
  features: readonly MachiningFeatureLike[],
  occurrencesOf: OccurrencesOf,
): ThreadEntry[] {
  return features
    .filter(
      (f) =>
        f.type === 'SimpleHole' &&
        (f.variant === 'threaded' ||
          isTappedCross(f) ||
          (isPattern(f) && f.params?.hole_type === 'tapped')),
    )
    .map((f) => {
      const count = holesOf(f);
      const depth = Number(f.params?.depth_mm) || 0;
      const drill =
        Number(isPattern(f) ? f.params?.hole_diameter_mm : f.params?.diameter_mm) || 0;
      const offAxis =
        isPattern(f) ||
        isTappedCross(f) ||
        (Number(f.params?.distance_from_axis_mm) || 0) > OFF_AXIS_MM;
      return {
        size: text(isPattern(f) ? f.params?.tap_spec : f.params?.spec),
        count,
        ...(depth > 0 ? { depthMm: depth } : {}),
        ...(drill > 0 ? { drillMm: drill } : {}),
        isThrough: Boolean(f.params?.through),
        occurrences: occurrencesOf(faceIdsOf(f)),
        liveCount: offAxis ? count : 0,
      };
    });
}

export function threadedHolesToCompare(
  features: readonly MachiningFeatureLike[],
  occurrencesOf: OccurrencesOf,
): { count: number; featureIds: string[] } {
  const threaded = features.filter(
    (f) => f.type === 'SimpleHole' && f.variant === 'threaded',
  );
  return {
    count: threaded.length,
    featureIds: [
      ...new Set(
        threaded.flatMap((f) => occurrencesOf(faceIdsOf(f)).map((o) => o.featureId)),
      ),
    ],
  };
}

export function tappedHolesOfGraph(features: unknown): ThreadEntry[] {
  if (!Array.isArray(features)) return [];
  const out: ThreadEntry[] = [];
  for (const f of features as Array<Record<string, any>>) {
    if (f?.feature_type !== 'SimpleHole' || typeof f.id !== 'string') continue;
    const bySize = new Map<string, ThreadEntry>();
    (Array.isArray(f.occurrences) ? f.occurrences : []).forEach(
      (o: Record<string, any>, occurrenceIndex: number) => {
        const size = text(o?.spec);
        if (o?.tapped !== true || size === '') return;
        const entry = bySize.get(size) ?? {
          size,
          count: 0,
          isThrough: f.variant === 'through',
          occurrences: [],
          liveCount: 0,
        };
        entry.count += Number(o?.hole_count) > 0 ? Number(o.hole_count) : 1;
        const depth = Number(o?.depth_mm);
        if (depth > 0) entry.depthMm = Math.max(entry.depthMm ?? 0, depth);
        const drill = Number(o?.diameter_mm ?? f.diameter_mm);
        if (drill > 0 && entry.drillMm == null) entry.drillMm = drill;
        (entry.occurrences ?? (entry.occurrences = [])).push({
          featureId: f.id,
          occurrenceIndex,
        });
        bySize.set(size, entry);
      },
    );
    out.push(...bySize.values());
  }
  return out;
}

export function threadSizeKey(size: string): { key: string; pitchMm?: number } {
  const raw = size.trim().toUpperCase();
  const metric = /^M\s*(\d+(?:\.\d+)?)(?:\s*[×X*]\s*(\d+(?:\.\d+)?))?/.exec(raw);
  if (metric)
    return { key: `M${metric[1]}`, ...(metric[2] ? { pitchMm: Number(metric[2]) } : {}) };
  const inch = unifiedThreadSize(raw)
    ? /^#?\d{1,2}(?:\/\d{1,2})?-\d{1,3}/.exec(raw)
    : null;
  return { key: inch ? inch[0].replace(/^#/, '') : raw || 'size not given' };
}

export function tappedHolesOfModel(
  featureGraph: unknown,
  occurrencesOf: OccurrencesOf = () => [],
): ThreadEntry[] {
  const fg = featureGraph as
    | {
        machining_features?: { features?: unknown };
        feature_graph_v2?: { features?: unknown };
        summary?: { drawingMeasure?: { holes?: unknown } };
      }
    | null
    | undefined;
  const machiningFeatures = fg?.machining_features?.features;
  if (Array.isArray(machiningFeatures))
    return tappedHolesOfFeatures(
      machiningFeatures as MachiningFeatureLike[],
      occurrencesOf,
    );
  const ofGraph = tappedHolesOfGraph(fg?.feature_graph_v2?.features);
  return ofGraph.length > 0
    ? ofGraph
    : tappedHolesOfDrawing(fg?.summary?.drawingMeasure?.holes);
}

export function tappedHolesOfDrawing(holes: unknown): ThreadEntry[] {
  if (!Array.isArray(holes)) return [];
  return (holes as Array<Record<string, unknown>>).flatMap((h): ThreadEntry[] => {
    const size = text(h?.thread).trim().split(/\s+/)[0] ?? '';
    const count = Number(h?.count);
    if (size === '' || !(count > 0)) return [];
    const through = h?.through === true;
    const depth = Number(h?.depthMm);
    return [
      {
        size,
        count,
        ...(depth > 0 && !through ? { depthMm: depth } : {}),
        isThrough: through,
        occurrences: [],
        liveCount: 0,
      },
    ];
  });
}

export function normalizeThreadSpecs(threads: readonly ThreadInput[]): ThreadEntry[] {
  interface Group {
    count: number;
    liveCount: number;
    pitchMm?: number;
    depthSum: number;
    depthCount: number;
    throughCount: number;
    occurrences: FeatureOccurrenceRef[];
  }
  const groups: Record<string, Group> = {};
  for (const t of threads) {
    const { key, pitchMm: written } = threadSizeKey(t.size ?? t.spec ?? '');
    const count = Number(t.count) || 0;
    if (count <= 0) continue;
    const pitchMm = t.pitchMm ?? written;
    const g: Group = groups[key] ?? {
      count: 0,
      liveCount: 0,
      pitchMm,
      depthSum: 0,
      depthCount: 0,
      throughCount: 0,
      occurrences: [],
    };
    g.occurrences.push(...(t.occurrences ?? []));
    g.count += count;
    g.liveCount += Math.min(count, Math.max(0, t.liveCount ?? 0));
    if (g.pitchMm == null && pitchMm != null) g.pitchMm = pitchMm;
    if (t.depthMm != null) {
      g.depthSum += t.depthMm * count;
      g.depthCount += count;
    }
    if (t.isThrough) g.throughCount += count;
    groups[key] = g;
  }
  return Object.entries(groups).map(([size, g]) => ({
    size,
    count: g.count,
    ...(g.pitchMm != null ? { pitchMm: g.pitchMm } : {}),
    ...(g.depthCount > 0
      ? { depthMm: Math.round((g.depthSum / g.depthCount) * 100) / 100 }
      : {}),
    ...(g.depthCount > 0 ? { isThrough: g.throughCount === g.depthCount } : {}),
    ...(g.occurrences.length > 0 ? { occurrences: g.occurrences } : {}),
    ...(g.liveCount > 0 ? { liveCount: g.liveCount } : {}),
  }));
}

export function mergeThreads(
  drawing: readonly ThreadInput[],
  cad: readonly ThreadInput[],
): ThreadEntry[] {
  const drawn = normalizeThreadSpecs(drawing);
  const found = normalizeThreadSpecs(cad);
  const bySize = new Map(found.map((t) => [t.size, t]));
  const merged = drawn.map((d) => {
    const c = bySize.get(d.size);
    if (!c) return d;
    bySize.delete(d.size);
    return {
      ...c,
      ...(c.pitchMm == null && d.pitchMm != null ? { pitchMm: d.pitchMm } : {}),
    };
  });
  return [...merged, ...bySize.values()];
}
