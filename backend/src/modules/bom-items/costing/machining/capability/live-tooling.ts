export const OFF_AXIS_MM = 3;

export interface LiveToolHole {
  diameterMm: number;
  count: number;
  why: 'cross' | 'off_axis';
}

interface MachiningFeatureLike {
  type?: unknown;
  variant?: unknown;
  params?: Record<string, unknown> | null;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

export function liveToolHoles(
  features: readonly MachiningFeatureLike[] | null | undefined,
): LiveToolHole[] {
  const byKey = new Map<string, LiveToolHole>();
  const add = (diameterMm: number | null, count: number, why: LiveToolHole['why']) => {
    if (diameterMm == null || count <= 0) return;
    const key = `${why}|${diameterMm}`;
    const h = byKey.get(key) ?? { diameterMm, count: 0, why };
    h.count += count;
    byKey.set(key, h);
  };
  for (const f of features ?? []) {
    if (f.type !== 'SimpleHole') continue;
    const p = f.params ?? {};
    if (f.variant === 'cross') add(num(p.diameter_mm), 1, 'cross');
    else if (f.variant === 'pcd_pattern')
      add(num(p.hole_diameter_mm), num(p.hole_count) ?? 0, 'off_axis');
    else if ((num(p.distance_from_axis_mm) ?? 0) > OFF_AXIS_MM)
      add(num(p.diameter_mm), 1, 'off_axis');
  }
  return [...byKey.values()].sort((a, b) =>
    a.why === b.why ? a.diameterMm - b.diameterMm : a.why === 'cross' ? -1 : 1,
  );
}

export function splitHoleGroups<G extends { diameter_mm: number; count: number }>(
  groups: readonly G[],
  live: readonly LiveToolHole[],
): { onAxis: G[]; offAxis: G[] } {
  const onAxis: G[] = [];
  const offAxis: G[] = [];
  for (const g of groups) {
    const liveCount = live
      .filter((h) => Math.abs(h.diameterMm - g.diameter_mm) < 1e-6)
      .reduce((sum, h) => sum + h.count, 0);
    const away = Math.min(g.count, liveCount);
    if (away > 0) offAxis.push(away === g.count ? g : { ...g, count: away });
    if (g.count - away > 0) onAxis.push(away === 0 ? g : { ...g, count: g.count - away });
  }
  return { onAxis, offAxis };
}

export const LATHE_MILLED_FEATURE_TYPES = ['Keyway', 'Slot', 'Flat'] as const;
export type LatheMilledFeatureType = (typeof LATHE_MILLED_FEATURE_TYPES)[number];

export const isLatheMilledFeatureType = (type: unknown): type is LatheMilledFeatureType =>
  (LATHE_MILLED_FEATURE_TYPES as readonly unknown[]).includes(type);

export interface LiveToolMilledFeature {
  type: LatheMilledFeatureType;
  count: number;
}

export interface LiveToolWork {
  holes: readonly LiveToolHole[];
  milled: readonly LiveToolMilledFeature[];
}

export function liveToolMilledFeatures(
  features: readonly unknown[] | null | undefined,
): LiveToolMilledFeature[] {
  const counts = new Map<LatheMilledFeatureType, number>();
  for (const f of (features ?? []) as {
    feature_type?: unknown;
    occurrences?: unknown;
  }[]) {
    const type = f.feature_type;
    if (!isLatheMilledFeatureType(type)) continue;
    const occurrences = Array.isArray(f.occurrences) ? f.occurrences.length : 0;
    counts.set(type, (counts.get(type) ?? 0) + (occurrences || 1));
  }
  return LATHE_MILLED_FEATURE_TYPES.flatMap((type) => {
    const count = counts.get(type);
    return count ? [{ type, count }] : [];
  });
}

const describeHoles = (holes: readonly LiveToolHole[]): string => {
  const total = (why: LiveToolHole['why']) =>
    holes.filter((h) => h.why === why).reduce((s, h) => s + h.count, 0);
  const sizes = (why: LiveToolHole['why']) =>
    holes
      .filter((h) => h.why === why)
      .map((h) => `${h.count}x Ø${h.diameterMm}`)
      .join(', ');
  return (['cross', 'off_axis'] as const)
    .filter((why) => total(why) > 0)
    .map(
      (why) =>
        `${total(why)} ${why === 'cross' ? 'cross' : 'off-axis'} hole${total(why) === 1 ? '' : 's'} (${sizes(why)})`,
    )
    .join(' and ');
};

const describeMilled = (milled: readonly LiveToolMilledFeature[]): string =>
  milled
    .map((m) => `${m.count} ${m.type.toLowerCase()}${m.count === 1 ? '' : 's'}`)
    .join(' and ');

export const describeLiveToolWork = (work: LiveToolWork): string =>
  [
    work.milled.length > 0 ? `mill the part's ${describeMilled(work.milled)}` : null,
    work.holes.length > 0
      ? `drill ${work.milled.length > 0 ? 'its' : "the part's"} ${describeHoles(work.holes)}`
      : null,
  ]
    .filter(Boolean)
    .join(' and ');

export function liveToolingVerdict(
  work: LiveToolWork,
  capability: { liveToolingPowerKw: number | null } | null | undefined,
  machineName: string,
): { capable: boolean; warnings: string[] } {
  if (work.holes.length === 0 && work.milled.length === 0)
    return { capable: true, warnings: [] };
  const kw = capability?.liveToolingPowerKw ?? null;
  if (kw != null && kw > 0) return { capable: true, warnings: [] };
  if (kw === 0) {
    return {
      capable: false,
      warnings: [
        `${machineName} has no live-tool spindle (memory/Machining/machine): it cannot ${describeLiveToolWork(work)}; a lathe with live tooling (C/Y axis) or a mill is needed.`,
      ],
    };
  }
  return {
    capable: true,
    warnings: [
      `Live tooling of ${machineName} is not on file: whether it can ${describeLiveToolWork(work)} is not checked.`,
    ],
  };
}
