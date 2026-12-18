const NO_HEAT_TREAT_CALLOUT_VALUES = new Set([
  'none',
  'n/a',
  'na',
  'as required',
  'not required',
  'no',
  'n/r',
]);

export function isRealHeatTreatmentCallout(
  heatTreatment: string | null | undefined,
): boolean {
  if (!heatTreatment) return false;
  const normalized = heatTreatment.trim().toLowerCase();
  return normalized.length > 0 && !NO_HEAT_TREAT_CALLOUT_VALUES.has(normalized);
}

interface WireEdmOccurrenceLike {
  length_mm?: number | null;
  width_mm?: number | null;
  depth_mm?: number | null;
  through_wall?: boolean | null;
  open_to_bore?: boolean | null;
  [key: string]: unknown;
}

export interface MillingReach {
  easyL2DRatio: number;
  toolHolderClearanceMm: number;
}

export function tooDeepToMill(
  occ: WireEdmOccurrenceLike,
  reach: MillingReach | null | undefined,
): boolean {
  if (!reach || occ.through_wall !== true || occ.open_to_bore === true) return false;
  const width = typeof occ.width_mm === 'number' ? occ.width_mm : null;
  const depth = typeof occ.depth_mm === 'number' ? occ.depth_mm : null;
  if (width == null || depth == null || !(width > 0) || !(depth > 0)) return false;
  return (depth + reach.toolHolderClearanceMm) / width > reach.easyL2DRatio;
}

interface WireEdmFeatureLike {
  id?: string;
  feature_type?: string;
  variant?: string;
  occurrences?: WireEdmOccurrenceLike[];
  [key: string]: unknown;
}

interface WireEdmCandidate {
  lengthMm: number;
  widthMm?: number | null;
  thicknessMm?: number | null;
  opening?: string | null;
  count: number;
  occurrences?: { featureId: string; occurrenceIndex: number }[];
}

interface WireEdmSplitResult {
  tooDeep: number;
  filteredFeatures: unknown[];
  wireEdmCandidates: WireEdmCandidate[];
}

export function splitWireEdmOccurrences(
  fgv2Features: unknown[] | null | undefined,
  heatTreatment: string | null | undefined,
  reach?: MillingReach | null,
): WireEdmSplitResult {
  if (!Array.isArray(fgv2Features) || fgv2Features.length === 0) {
    return { filteredFeatures: fgv2Features ?? [], wireEdmCandidates: [], tooDeep: 0 };
  }
  const hardened = isRealHeatTreatmentCallout(heatTreatment);
  if (!hardened && !reach) {
    return { filteredFeatures: fgv2Features, wireEdmCandidates: [], tooDeep: 0 };
  }
  let tooDeep = 0;

  const filteredFeatures: unknown[] = [];
  const groups = new Map<string, WireEdmCandidate>();

  for (const raw of fgv2Features) {
    const f = raw as WireEdmFeatureLike;
    const isElongatedSlot =
      f.feature_type === 'Slot' && (f.variant === 'straight' || f.variant === 'radial');
    if (!isElongatedSlot) {
      filteredFeatures.push(raw);
      continue;
    }

    const occurrences = Array.isArray(f.occurrences) ? f.occurrences : [];
    const unresolved: WireEdmOccurrenceLike[] = [];
    for (const [occurrenceIndex, occ] of occurrences.entries()) {
      const deep = !hardened && tooDeepToMill(occ, reach);
      if (!hardened && !deep) {
        unresolved.push(occ);
        continue;
      }
      const lengthMm = typeof occ.length_mm === 'number' ? occ.length_mm : null;
      if (lengthMm == null || lengthMm <= 0) {
        unresolved.push(occ);
        continue;
      }
      if (deep) tooDeep += 1;
      const widthMm =
        typeof occ.width_mm === 'number' && occ.width_mm > 0 ? occ.width_mm : null;
      const thicknessMm =
        typeof occ.depth_mm === 'number' && occ.depth_mm > 0 ? occ.depth_mm : null;
      const opening = typeof occ.opening === 'string' ? occ.opening : null;
      const key = `${lengthMm}|${widthMm ?? ''}|${thicknessMm ?? ''}|${opening ?? ''}`;
      const ref = typeof f.id === 'string' ? [{ featureId: f.id, occurrenceIndex }] : [];
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        if (ref.length > 0)
          existing.occurrences = [...(existing.occurrences ?? []), ...ref];
      } else
        groups.set(key, {
          lengthMm,
          ...(widthMm != null ? { widthMm } : {}),
          ...(thicknessMm != null ? { thicknessMm } : {}),
          ...(opening != null ? { opening } : {}),
          count: 1,
          ...(ref.length > 0 ? { occurrences: ref } : {}),
        });
    }

    if (unresolved.length > 0) {
      filteredFeatures.push({ ...f, occurrences: unresolved });
    }
  }

  return { filteredFeatures, wireEdmCandidates: [...groups.values()], tooDeep };
}
