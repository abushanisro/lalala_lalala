import type { SourceRef } from '../../dto/cost-breakdown.dto';

export interface FeatureOccurrenceRef {
  featureId: string;
  occurrenceIndex: number;
}

type GraphFeature = {
  id?: unknown;
  occurrences?: ReadonlyArray<{ face_ids?: readonly unknown[] }>;
};

export function occurrenceByFace(
  features: ReadonlyArray<GraphFeature> | null | undefined,
): Map<number, FeatureOccurrenceRef> {
  const out = new Map<number, FeatureOccurrenceRef>();
  for (const f of features ?? []) {
    if (typeof f.id !== 'string') continue;
    (f.occurrences ?? []).forEach((o, occurrenceIndex) => {
      for (const face of o.face_ids ?? []) {
        if (typeof face === 'number' && !out.has(face))
          out.set(face, { featureId: f.id as string, occurrenceIndex });
      }
    });
  }
  return out;
}

export function occurrencesOfFaces(
  faceIds: readonly unknown[] | null | undefined,
  byFace: ReadonlyMap<number, FeatureOccurrenceRef>,
): FeatureOccurrenceRef[] {
  const seen = new Set<string>();
  const out: FeatureOccurrenceRef[] = [];
  for (const face of faceIds ?? []) {
    const o = typeof face === 'number' ? byFace.get(face) : undefined;
    if (!o) continue;
    const key = `${o.featureId}#${o.occurrenceIndex}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(o);
    }
  }
  return out;
}

export function featuresRef(
  label: string,
  occurrences: readonly FeatureOccurrenceRef[] | null | undefined,
): SourceRef | undefined {
  return occurrences && occurrences.length > 0
    ? { kind: 'features', label, features: occurrences.map((o) => ({ ...o })) }
    : undefined;
}
