interface KeywayOccurrenceLike {
  length_mm?: number | null;
  width_mm?: number | null;
  depth_mm?: number | null;
  walled_fraction?: number | null;
  [key: string]: unknown;
}

const OPEN_END_TOLERANCE = 0.02;

export function isClosedKeyway(
  lengthMm: number,
  widthMm: number,
  walledFraction: number | null | undefined,
): boolean {
  if (typeof walledFraction !== 'number') return false;
  const openBothEnds = (2 * lengthMm) / (2 * lengthMm + 2 * widthMm);
  return walledFraction > openBothEnds + OPEN_END_TOLERANCE;
}

interface KeywayFeatureLike {
  id?: unknown;
  feature_type?: string;
  occurrences?: KeywayOccurrenceLike[];
  [key: string]: unknown;
}

interface KeywayCandidate {
  lengthMm: number;
  widthMm: number;
  depthMm: number;
  count: number;
  occurrences?: { featureId: string; occurrenceIndex: number }[];
}

interface KeywaySplitResult {
  filteredFeatures: unknown[];
  keywayCandidates: KeywayCandidate[];
}

export function broachWidthRangeMm(
  ref: { pullRows: any[]; shimRows: any[] } | null | undefined,
): { min: number; max: number } | null {
  const widths = [...(ref?.pullRows ?? []), ...(ref?.shimRows ?? [])]
    .map((r) => r['Keyway Width (mm)'])
    .filter((w): w is number => typeof w === 'number' && w > 0);
  return widths.length > 0
    ? { min: Math.min(...widths), max: Math.max(...widths) }
    : null;
}

export function broachLengthRangeMm(
  ref: { pullRows: any[]; shimRows: any[] } | null | undefined,
  widthMm: number,
): { min: number; max: number } | null {
  const rows = [...(ref?.pullRows ?? []), ...(ref?.shimRows ?? [])].filter(
    (r) =>
      typeof r['Keyway Width (mm)'] === 'number' &&
      r['Keyway Width (mm)'] > 0 &&
      typeof r['Min Keyway Length (mm)'] === 'number' &&
      typeof r['Max Keyway Length (mm)'] === 'number',
  );
  if (rows.length === 0) return null;
  const nearest = rows.reduce(
    (best, r) =>
      Math.abs(r['Keyway Width (mm)'] - widthMm) < Math.abs(best - widthMm)
        ? r['Keyway Width (mm)']
        : best,
    rows[0]['Keyway Width (mm)'] as number,
  );
  const at = rows.filter((r) => Math.abs(r['Keyway Width (mm)'] - nearest) < 0.05);
  return {
    min: Math.min(...at.map((r) => r['Min Keyway Length (mm)'] as number)),
    max: Math.max(...at.map((r) => r['Max Keyway Length (mm)'] as number)),
  };
}

export function splitKeywayOccurrences(
  fgv2Features: unknown[] | null | undefined,
  broachWidthMm?: { min: number; max: number } | null,
  broachLengthMm?: (widthMm: number) => { min: number; max: number } | null,
): KeywaySplitResult {
  if (!Array.isArray(fgv2Features) || fgv2Features.length === 0) {
    return { filteredFeatures: fgv2Features ?? [], keywayCandidates: [] };
  }

  const filteredFeatures: unknown[] = [];
  const groups = new Map<string, KeywayCandidate>();

  for (const raw of fgv2Features) {
    const f = raw as KeywayFeatureLike;
    if (f.feature_type !== 'Keyway') {
      filteredFeatures.push(raw);
      continue;
    }

    const occurrences = Array.isArray(f.occurrences) ? f.occurrences : [];
    const unresolved: KeywayOccurrenceLike[] = [];
    for (const [occurrenceIndex, occ] of occurrences.entries()) {
      const lengthMm = typeof occ.length_mm === 'number' ? occ.length_mm : null;
      const widthMm = typeof occ.width_mm === 'number' ? occ.width_mm : null;
      const depthMm = typeof occ.depth_mm === 'number' ? occ.depth_mm : null;
      const outsideBroaches =
        broachWidthMm != null &&
        widthMm != null &&
        (widthMm < broachWidthMm.min || widthMm > broachWidthMm.max);
      const lengths =
        widthMm != null && lengthMm != null ? broachLengthMm?.(widthMm) : null;
      const noBroachThatLong =
        lengths != null &&
        lengthMm != null &&
        (lengthMm < lengths.min || lengthMm > lengths.max);
      if (
        lengthMm == null ||
        widthMm == null ||
        depthMm == null ||
        outsideBroaches ||
        noBroachThatLong ||
        isClosedKeyway(lengthMm, widthMm, occ.walled_fraction)
      ) {
        unresolved.push(occ);
        continue;
      }
      const key = `${lengthMm}|${widthMm}|${depthMm}`;
      const ref = typeof f.id === 'string' ? [{ featureId: f.id, occurrenceIndex }] : [];
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        if (ref.length > 0)
          existing.occurrences = [...(existing.occurrences ?? []), ...ref];
      } else
        groups.set(key, {
          lengthMm,
          widthMm,
          depthMm,
          count: 1,
          ...(ref.length > 0 ? { occurrences: ref } : {}),
        });
    }

    if (unresolved.length > 0) {
      filteredFeatures.push({ ...f, occurrences: unresolved });
    }
  }

  return { filteredFeatures, keywayCandidates: [...groups.values()] };
}
