interface FeatureOccurrenceLike {
  depth_mm?: number;
  material_removed_mm3?: number;
  [key: string]: unknown;
}

interface HoleFeatureLike {
  feature_type?: string;
  variant?: string;
  diameter_mm?: number;
  occurrences?: FeatureOccurrenceLike[];
  [key: string]: unknown;
}

export interface DeepHoleCandidate {
  diameterMm: number;
  depthMm: number;
  count: number;
}

interface DeepHoleSplitResult {
  filteredFeatures: unknown[];
  gunDrillCandidates: DeepHoleCandidate[];
  deepBoreCandidates: DeepHoleCandidate[];
}

interface DeepHoleRules {
  gunDrillMinLd: number;
  deepBoreMinLd: number;
  deepBoreMinDiameterMm: number;
}

export function resolveDeepHoleRules(
  rows:
    | ReadonlyArray<{ OperationName?: string; LowerBound?: number; Comment?: string }>
    | null
    | undefined,
): { rules: DeepHoleRules | null; missing: string[] } {
  const lower = (op: string, comment: string): number | null => {
    const r = (rows ?? []).find((x) => x.OperationName === op && x.Comment === comment);
    const v = r ? Number(r.LowerBound) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const gunDrillMinLd = lower('Gun Drilling', 'Ratio of L/D');
  const deepBoreMinLd = lower('Deep Boring Ratio', 'Ratio of L/D');
  const deepBoreMinDiameterMm = lower('Deep Boring', 'Minimum diameter');
  const missing = [
    gunDrillMinLd == null ? 'Gun Drilling L/D' : null,
    deepBoreMinLd == null ? 'Deep Boring Ratio L/D' : null,
    deepBoreMinDiameterMm == null ? 'Deep Boring minimum diameter' : null,
  ].filter((m): m is string => m != null);
  if (missing.length > 0) return { rules: null, missing };
  return {
    rules: {
      gunDrillMinLd: gunDrillMinLd!,
      deepBoreMinLd: deepBoreMinLd!,
      deepBoreMinDiameterMm: deepBoreMinDiameterMm!,
    },
    missing,
  };
}

const PLAIN_HOLE_VARIANTS = new Set(['through', 'blind']);

export function splitDeepHoleOccurrences(
  fgv2Features: unknown[] | null | undefined,
  rules: DeepHoleRules | null,
): DeepHoleSplitResult {
  if (!rules || !Array.isArray(fgv2Features) || fgv2Features.length === 0) {
    return {
      filteredFeatures: fgv2Features ?? [],
      gunDrillCandidates: [],
      deepBoreCandidates: [],
    };
  }

  const gunDrillCandidates: DeepHoleCandidate[] = [];
  const deepBoreCandidates: DeepHoleCandidate[] = [];
  const filteredFeatures: unknown[] = [];

  for (const raw of fgv2Features) {
    const f = raw as HoleFeatureLike;
    const isPlainHole =
      f.feature_type === 'SimpleHole' && PLAIN_HOLE_VARIANTS.has(f.variant ?? '');
    const diamMm = typeof f.diameter_mm === 'number' ? f.diameter_mm : 0;
    const occurrences = Array.isArray(f.occurrences) ? f.occurrences : [];

    if (!isPlainHole || diamMm <= 0 || occurrences.length === 0) {
      filteredFeatures.push(raw);
      continue;
    }

    const kept: FeatureOccurrenceLike[] = [];
    const gun = { count: 0, depthSum: 0 };
    const bore = { count: 0, depthSum: 0 };

    for (const occ of occurrences) {
      const depthMm = typeof occ.depth_mm === 'number' ? occ.depth_mm : 0;
      const ld = depthMm > 0 ? depthMm / diamMm : 0;
      if (diamMm >= rules.deepBoreMinDiameterMm && ld >= rules.deepBoreMinLd) {
        bore.count += 1;
        bore.depthSum += depthMm;
      } else if (ld >= rules.gunDrillMinLd) {
        gun.count += 1;
        gun.depthSum += depthMm;
      } else {
        kept.push(occ);
      }
    }

    if (gun.count > 0)
      gunDrillCandidates.push({
        diameterMm: diamMm,
        depthMm: gun.depthSum / gun.count,
        count: gun.count,
      });
    if (bore.count > 0)
      deepBoreCandidates.push({
        diameterMm: diamMm,
        depthMm: bore.depthSum / bore.count,
        count: bore.count,
      });

    if (kept.length > 0) {
      filteredFeatures.push({ ...f, occurrences: kept });
    }
  }

  return { filteredFeatures, gunDrillCandidates, deepBoreCandidates };
}
