const ROUNDING_MM3 = 1;

export interface StockExcess {
  pieceMm3: number;
  partMm3: number;
  featureRemovedMm3: number;
  facedMm3: number;
  excessMm3: number;
  inconsistent: boolean;
  partAreaMm2?: number;
}

export function isTurnedDiameter(feature: unknown): boolean {
  const f = feature as { feature_type?: unknown; variant?: unknown } | null;
  return f?.feature_type === 'Ring' && f.variant === 'outer_diameter';
}

export function featureRemovedVolumeMm3(
  features: readonly unknown[] | null | undefined,
): number {
  let total = 0;
  for (const feature of features ?? []) {
    if (isTurnedDiameter(feature)) continue;
    const occurrences = (feature as { occurrences?: unknown } | null)?.occurrences;
    for (const occurrence of Array.isArray(occurrences) ? occurrences : []) {
      const mm3 = Number(
        (occurrence as { material_removed_mm3?: unknown } | null)?.material_removed_mm3,
      );
      if (mm3 > 0) total += mm3;
    }
  }
  return total;
}

export function stockExcess(volumes: {
  pieceMm3: number;
  partMm3: number;
  featureRemovedMm3: number;
  facedMm3?: number;
  partAreaMm2?: number;
}): StockExcess {
  const facedMm3 = volumes.facedMm3 ?? 0;
  const rest = volumes.pieceMm3 - volumes.partMm3 - volumes.featureRemovedMm3 - facedMm3;
  return {
    ...volumes,
    facedMm3,
    excessMm3: rest > ROUNDING_MM3 ? rest : 0,
    inconsistent: rest < -ROUNDING_MM3,
  };
}

export const LARGEST_ROUGHING_CUTTER_MM = 60;
export const BULK_CAVITY_MIN_WIDTH_MM = 2 * LARGEST_ROUGHING_CUTTER_MM;

interface CavityOccurrence {
  material_removed_mm3?: unknown;
  extents_mm?: unknown;
  steps?: unknown;
}
interface CavityFeature {
  feature_type?: unknown;
  diameter_mm?: unknown;
  occurrences?: unknown;
}

function cavityWidthMm(
  feature: CavityFeature,
  occurrence: CavityOccurrence,
): number | null {
  const type = feature.feature_type;
  if (type === 'PocketV2') {
    const e = Array.isArray(occurrence.extents_mm)
      ? occurrence.extents_mm
          .map(Number)
          .filter((n) => n > 0)
          .sort((a, b) => b - a)
      : [];
    return e.length >= 2 ? e[1] : null;
  }
  if (type === 'SimpleHole') {
    const d = Number(feature.diameter_mm);
    return d > 0 ? d : null;
  }
  if (type === 'MultiStepHole') {
    const d = Array.isArray(occurrence.steps)
      ? Math.max(
          0,
          ...occurrence.steps.map(
            (st) => Number((st as { diameter_mm?: unknown })?.diameter_mm) || 0,
          ),
        )
      : 0;
    return d > 0 ? d : null;
  }
  return null;
}

export function withoutBulkCavities<T>(features: readonly T[] | null | undefined): {
  kept: T[];
  cavities: number;
  cavityMm3: number;
} {
  let cavities = 0;
  let cavityMm3 = 0;
  const kept: T[] = [];
  for (const feature of features ?? []) {
    const f = feature as unknown as CavityFeature;
    const occurrences = Array.isArray(f?.occurrences)
      ? (f.occurrences as CavityOccurrence[])
      : null;
    if (!occurrences) {
      kept.push(feature);
      continue;
    }
    const rest = occurrences.filter((o) => {
      const mm3 = Number(o?.material_removed_mm3);
      const width = cavityWidthMm(f, o);
      const bulk = mm3 > 0 && width != null && width >= BULK_CAVITY_MIN_WIDTH_MM;
      if (bulk) {
        cavities += 1;
        cavityMm3 += mm3;
      }
      return !bulk;
    });
    if (rest.length === occurrences.length) kept.push(feature);
    else if (rest.length > 0) kept.push({ ...feature, occurrences: rest });
  }
  return { kept, cavities, cavityMm3 };
}
