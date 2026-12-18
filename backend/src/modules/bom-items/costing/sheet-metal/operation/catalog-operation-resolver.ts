export interface SheetMetalFeature {
  id: string;
  feature_type: string;
  variant: string;
  diameter_mm?: number | null;
  occurrences: ReadonlyArray<{ face_ids?: ReadonlyArray<number> | null }>;
}

interface PunchLimits {
  minPunchDiameterMm: number | null;
  maxPunchSizeMm: number | null;
  maxNibbledPerimeterFraction: number | null;
}

export interface CatalogOperation {
  operations: string[];
  featureType: string;
  variant: string;
  diameterMm: number | null;
  count: number;
  featureIds: string[];
  status: 'resolved' | 'undecided' | 'infeasible';
  children: Array<{
    operation: string;
    featureType: string;
    featureFaceIds?: number[][];
  }>;
  reason?: string;
  featureFaceIds?: number[][];
}

interface Pair {
  operation: string;
  featureType: string;
}

const FINISHING_ONLY: ReadonlySet<string> = new Set(['finishing']);

export function catalogPairs(raw: string): Pair[] {
  return raw
    .split(':')
    .filter((s) => s.includes('//'))
    .map((s) => {
      const [operation, featureType] = s.split('//');
      return { operation: operation!.trim(), featureType: featureType!.trim() };
    });
}

function facesClaimedBySpecificHoles(
  features: readonly SheetMetalFeature[],
): Set<number> {
  const claimed = new Set<number>();
  for (const f of features) {
    if (f.feature_type !== 'SimpleHole' || f.variant === 'through') continue;
    for (const o of f.occurrences) for (const id of o.face_ids ?? []) claimed.add(id);
  }
  return claimed;
}

export function resolveCatalogOperations(input: {
  catalogRaw: readonly string[];
  features: readonly SheetMetalFeature[];
  operationKinds: ReadonlyMap<string, string>;
  variantKinds: ReadonlyMap<string, ReadonlySet<string>>;
  punchLimits: PunchLimits;
}): CatalogOperation[] {
  const { catalogRaw, features, operationKinds, variantKinds, punchLimits } = input;

  const byType = new Map<string, Map<string, Pair[]>>();
  for (const raw of catalogRaw) {
    const [top, child] = catalogPairs(raw);
    if (!top) continue;
    const ops = byType.get(top.featureType) ?? new Map<string, Pair[]>();
    byType.set(top.featureType, ops);
    const children = ops.get(top.operation) ?? [];
    ops.set(top.operation, children);
    if (
      child &&
      !children.some(
        (c) => c.operation === child.operation && c.featureType === child.featureType,
      )
    ) {
      children.push(child);
    }
  }

  const stepOperations = new Set([...byType.values()].flatMap((ops) => [...ops.keys()]));
  const finishingOnly =
    stepOperations.size > 0 &&
    [...stepOperations].every((op) => operationKinds.get(op) === 'finishing');

  const claimed = facesClaimedBySpecificHoles(features);
  const results: CatalogOperation[] = [];

  for (const f of features) {
    const ops = byType.get(f.feature_type);
    const allowed = finishingOnly
      ? FINISHING_ONLY
      : variantKinds.get(`${f.feature_type}:${f.variant}`);
    if (!ops || !allowed) continue;

    const occurrences =
      f.feature_type === 'SimpleHole' && f.variant === 'through'
        ? f.occurrences.filter((o) => !(o.face_ids ?? []).some((id) => claimed.has(id)))
        : f.occurrences;
    if (occurrences.length === 0) continue;

    let candidates = [...ops.keys()].filter((op) =>
      allowed.has(operationKinds.get(op) ?? ''),
    );
    if (candidates.length === 0) continue;

    let reason: string | undefined;
    const d = f.diameter_mm ?? null;
    const kindOf = (op: string) => operationKinds.get(op);
    const hasPunch = candidates.some((op) => kindOf(op) === 'punch');
    const hasNibble = candidates.some((op) => kindOf(op) === 'nibble');
    const onlyPunchAndNibble = candidates.every(
      (op) => kindOf(op) === 'punch' || kindOf(op) === 'nibble',
    );
    const nibbleCap = punchLimits.maxNibbledPerimeterFraction;
    if (
      f.feature_type === 'Blank' &&
      hasPunch &&
      hasNibble &&
      onlyPunchAndNibble &&
      nibbleCap != null
    ) {
      candidates = candidates.filter((op) => kindOf(op) === 'punch');
      reason = `Outline punched with the machine tools; at most ${Math.round(nibbleCap * 100)}% of the perimeter may be nibbled (turretMaxPercentNibbledPeriemter).`;
    } else if (d != null && (hasPunch || hasNibble)) {
      const { minPunchDiameterMm: min, maxPunchSizeMm: max } = punchLimits;
      if (min != null && d < min) {
        candidates = candidates.filter(
          (op) => kindOf(op) !== 'punch' && kindOf(op) !== 'nibble',
        );
        reason = `Ø${d} mm is below the smallest punchable hole (${min.toFixed(2)} mm = minPunchingThicknessFactor × thickness).`;
      } else if (max != null && hasPunch && hasNibble) {
        candidates = candidates.filter(
          (op) => kindOf(op) !== (d <= max ? 'nibble' : 'punch'),
        );
        reason =
          d <= max
            ? `Ø${d} mm fits one punch tool (max punch size ${max} mm): punched, not nibbled.`
            : `Ø${d} mm exceeds the largest punch tool (${max} mm): nibbled.`;
      }
    }

    const status: CatalogOperation['status'] =
      candidates.length === 0
        ? 'infeasible'
        : candidates.length === 1
          ? 'resolved'
          : 'undecided';
    if (status === 'undecided' && !reason) {
      reason =
        'The catalog lists several operations for this feature on this process; no data here decides between them.';
    }
    candidates.sort();
    results.push({
      operations: candidates,
      featureType: f.feature_type,
      variant: f.variant,
      diameterMm: d,
      count: occurrences.length,
      featureIds: [f.id],
      status,
      children: status === 'resolved' ? (ops.get(candidates[0]!) ?? []) : [],
      ...(reason ? { reason } : {}),
    });
  }

  return results.sort(
    (a, b) =>
      a.featureType.localeCompare(b.featureType) ||
      (a.diameterMm ?? 0) - (b.diameterMm ?? 0),
  );
}
