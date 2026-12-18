const DRILL = 'Drilling // SimpleHole';
const TAP = 'Tapping // SimpleHole';

interface FeatureLike {
  feature_type?: unknown;
  canonical_operation?: string | null;
  occurrences?: readonly { tapped?: boolean | null }[] | null;
}

export function featureOperations(
  f: FeatureLike,
  tapped: boolean = (f.occurrences ?? []).some((o) => o.tapped === true),
): string[] {
  if (!f.canonical_operation) return [];
  if (f.feature_type === 'SimpleHole' && tapped) return [DRILL, TAP];
  return [f.canonical_operation];
}

export function operationsLabel(operations: readonly string[]): string {
  if (operations.length === 0) return '';
  const parts = operations.map((o) => o.split('//').map((s) => s.trim()));
  const feature = parts[0]?.[1];
  return parts.every((p) => p[1] === feature) && feature
    ? `${parts.map((p) => p[0]).join(' → ')} // ${feature}`
    : operations.join(' → ');
}
