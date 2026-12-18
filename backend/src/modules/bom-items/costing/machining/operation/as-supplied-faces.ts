const FACE_FEATURES: ReadonlySet<string> = new Set(['PlanarFace', 'CurvedWall']);

type Feature = { feature_type?: unknown; variant?: unknown; occurrences?: unknown };
type Occurrence = { face_ids?: unknown };

export function withoutAsSuppliedFaces<T>(
  features: T[] | null | undefined,
  asSuppliedFaceIds: ReadonlySet<number>,
): T[] | null {
  if (!Array.isArray(features)) return null;
  if (asSuppliedFaceIds.size === 0) return features;
  const supplied = (o: Occurrence) =>
    Array.isArray(o?.face_ids) &&
    o.face_ids.length > 0 &&
    o.face_ids.every((id) => asSuppliedFaceIds.has(id as number));
  return features.flatMap((feature) => {
    const f = feature as Feature;
    const isFace =
      typeof f?.feature_type === 'string' &&
      FACE_FEATURES.has(f.feature_type) &&
      (f.variant ?? 'default') === 'default';
    if (!isFace || !Array.isArray(f.occurrences)) return [feature];
    const kept = (f.occurrences as Occurrence[]).filter((o) => !supplied(o));
    if (kept.length === f.occurrences.length) return [feature];
    return kept.length ? [{ ...feature, occurrences: kept }] : [];
  });
}
