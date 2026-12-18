import type { FeatureNodeV2, FeatureOccurrence } from '@/lib/types/manufacturing';

import { isBlankProfile } from './feature-graph';

type CutCategory = NonNullable<FeatureOccurrence['cut_category']>;

const CATEGORY_LABEL: Record<CutCategory, string> = {
  outer_profile: 'Outer profile',
  circular_holes: 'Round holes',
  internal_profiles: 'Internal cut-outs',
};

export interface CutLengthPart {
  category: CutCategory;
  label: string;
  lengthMm: number;
  highlight: FeatureNodeV2;
}

export interface CutLengthHighlight {
  all: FeatureNodeV2;
  parts: CutLengthPart[];
}

export function cutLengthHighlight(
  features: readonly FeatureNodeV2[],
): CutLengthHighlight | null {
  const blank = features.find(isBlankProfile);
  if (!blank) return null;
  const node = (id: string, occurrences: FeatureOccurrence[]): FeatureNodeV2 => ({
    id,
    feature_type: blank.feature_type,
    occurrences,
  });
  const parts: CutLengthPart[] = blank.occurrences.flatMap((o) => {
    const category = o.cut_category;
    if (!category || o.face_ids.length === 0) return [];
    return [
      {
        category,
        label: CATEGORY_LABEL[category],
        lengthMm: o.length_mm ?? 0,
        highlight: node(`cut_length_${category}`, [o]),
      },
    ];
  });
  if (parts.length === 0) return null;
  return {
    all: node(
      'cut_length_all',
      parts.flatMap((p) => p.highlight.occurrences),
    ),
    parts,
  };
}
