import type { PlasticFeatureGraph } from '../operation/plastic-catalog-operations.service';

export type InsertClass = 'small' | 'medium' | 'large';
const CLASSES: readonly InsertClass[] = ['small', 'medium', 'large'];
const MM2_PER_IN2 = 645.16;

export interface MeasuredRib {
  heightMm: number;
  lengthMm: number;
  thicknessMm: number;
}
export interface RibSignals {
  measured: MeasuredRib[];
  heightOnlyMm?: number[];
  unmeasured: number;
}

export interface RibInsertReference {
  thresholdMm: number;
  areaIn2: Record<InsertClass, number>;
  electrodeIn3: Record<InsertClass, number>;
  burns: Record<InsertClass, number>;
  designHours: Record<InsertClass, number>;
  cutterPathHours: number;
  spottingHours: number;
  assemblyHours: number;
  electrodeBurnFraction: number;
  electrodeUsdPerIn3: number;
  burnRateMm3PerMin: number;
  pocketRateMm3PerMin: number;
  pocketSetupHours: number;
}

export function ribSignals(
  graph: PlasticFeatureGraph | null | undefined,
): RibSignals | null {
  if (
    !graph ||
    graph.schema !== 'plastic_feature_graph_v1' ||
    !Array.isArray(graph.items)
  )
    return null;
  const measured: MeasuredRib[] = [];
  const heightOnlyMm: number[] = [];
  let unmeasured = 0;
  for (const f of graph.items) {
    if (f.feature_type !== 'Rib') continue;
    const ribs = (f.attributes?.ribs ?? []).filter(
      (r) => r.height_mm > 0 && r.length_mm > 0 && r.thickness_mm > 0,
    );
    measured.push(
      ...ribs.map((r) => ({
        heightMm: r.height_mm,
        lengthMm: r.length_mm,
        thicknessMm: r.thickness_mm,
      })),
    );
    const rest = [...(f.attributes?.heights_mm ?? [])].filter(
      (h) => Number.isFinite(h) && h >= 0,
    );
    for (const r of ribs) {
      const i = rest.indexOf(r.height_mm);
      if (i >= 0) rest.splice(i, 1);
    }
    heightOnlyMm.push(...rest);
    unmeasured += Math.max(0, (f.attributes?.count ?? 0) - ribs.length - rest.length);
  }
  return { measured, heightOnlyMm, unmeasured };
}

export interface RibInsertPlan {
  counts: Record<InsertClass, number>;
  oversize: number;
  unmeasured: number;
  priced: boolean;
}

export function planRibInserts(
  ribs: RibSignals | null,
  ref: RibInsertReference,
): RibInsertPlan {
  const counts: Record<InsertClass, number> = { small: 0, medium: 0, large: 0 };
  let oversize = 0;
  for (const r of ribs?.measured ?? []) {
    if (!(r.heightMm > ref.thresholdMm)) continue;
    const footprintIn2 = (r.lengthMm * r.thicknessMm) / MM2_PER_IN2;
    const cls = CLASSES.find((c) => footprintIn2 <= ref.areaIn2[c]);
    if (cls) counts[cls] += 1;
    else oversize += 1;
  }
  const unmeasured =
    (ribs?.unmeasured ?? 0) +
    (ribs?.heightOnlyMm ?? []).filter((h) => h > ref.thresholdMm).length;
  return {
    counts,
    oversize,
    unmeasured,
    priced: ribs != null && unmeasured === 0 && oversize === 0,
  };
}

export function ribInsertQuantities(plan: RibInsertPlan, ref: RibInsertReference) {
  const sum = (per: (c: InsertClass) => number) =>
    CLASSES.reduce((t, c) => t + plan.counts[c] * per(c), 0);
  const breakdown =
    CLASSES.filter((c) => plan.counts[c] > 0)
      .map((c) => `${plan.counts[c]} ${c}`)
      .join(' + ') || 'none';
  return {
    inserts: sum(() => 1),
    areaIn2: sum((c) => ref.areaIn2[c]),
    electrodeIn3: sum((c) => ref.electrodeIn3[c] * ref.burns[c]),
    burnedIn3: sum((c) => ref.electrodeIn3[c] * ref.burns[c] * ref.electrodeBurnFraction),
    designHours: sum((c) => ref.designHours[c]),
    breakdown,
  };
}
