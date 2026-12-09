import { describe, expect, it } from 'vitest';

import { completedPicks, isPicksHighlight, picksHighlight, togglePick, unpickedInstances, wholeFeaturePicks } from '@/lib/features/multi-pick';
import { buildSelectedFeatureCard } from '@/lib/features/selected-feature-card';
import type { FeatureNodeV2 } from '@/lib/types/manufacturing';

const occurrence = (faces: number[]) => ({ centroid: [0, 0, 0] as [number, number, number], face_ids: faces });
// Two countersunk edges of one feature, and a hole of another.
const edges = { id: 'edge-1', feature_type: 'Edge', variant: 'countersink', diameter_mm: 15.2, occurrences: [occurrence([3]), occurrence([7])] } as unknown as FeatureNodeV2;
const hole = { id: 'hole-1', feature_type: 'SimpleHole', diameter_mm: 6, occurrences: [occurrence([11, 12])] } as unknown as FeatureNodeV2;
const features = [edges, hole];

describe('several feature instances picked on the model', () => {
  it('a modifier click adds an instance, and takes it back when it is already picked', () => {
    const one = togglePick([], { featureId: 'edge-1', occurrenceIndex: 0 });
    const two = togglePick(one, { featureId: 'edge-1', occurrenceIndex: 1 });
    expect(two).toEqual([{ featureId: 'edge-1', occurrenceIndex: 0 }, { featureId: 'edge-1', occurrenceIndex: 1 }]);
    expect(togglePick(two, { featureId: 'edge-1', occurrenceIndex: 0 })).toEqual([{ featureId: 'edge-1', occurrenceIndex: 1 }]);
  });

  it('the whole feature is every one of its instances', () => {
    expect(wholeFeaturePicks(edges)).toEqual([{ featureId: 'edge-1', occurrenceIndex: 0 }, { featureId: 'edge-1', occurrenceIndex: 1 }]);
  });

  it('says how many instances of the picked features are still unpicked, and completes them', () => {
    const one = [{ featureId: 'edge-1', occurrenceIndex: 1 }];
    expect(unpickedInstances(one, features)).toBe(1);
    expect(completedPicks(one, features)).toEqual(wholeFeaturePicks(edges));
    expect(unpickedInstances(wholeFeaturePicks(edges), features)).toBe(0);
    expect(unpickedInstances([], features)).toBe(0);
  });

  it('picks within one feature are that feature narrowed to the picked instances, under an id of their own', () => {
    const lit = picksHighlight(wholeFeaturePicks(edges), features);
    expect(isPicksHighlight(lit?.id)).toBe(true);
    expect(lit?.feature_type).toBe('Edge');
    expect(lit?.diameter_mm).toBe(15.2);
    expect(lit?.occurrences.map((o) => o.face_ids)).toEqual([[3], [7]]);
  });

  it('picks across features carry the faces of each, and nothing a single feature measured', () => {
    const lit = picksHighlight([{ featureId: 'edge-1', occurrenceIndex: 0 }, { featureId: 'hole-1', occurrenceIndex: 0 }], features);
    expect(lit?.occurrences.map((o) => o.face_ids)).toEqual([[3], [11, 12]]);
    expect(lit?.diameter_mm).toBeUndefined();
  });

  it('a pick that names no existing instance is left out; none at all is no highlight', () => {
    expect(picksHighlight([{ featureId: 'edge-1', occurrenceIndex: 9 }], features)).toBeNull();
    expect(picksHighlight([{ featureId: 'gone', occurrenceIndex: 0 }, { featureId: 'hole-1', occurrenceIndex: 0 }], features)?.occurrences).toHaveLength(1);
    expect(isPicksHighlight('edge-1')).toBe(false);
  });

  it('the card on the viewer reads the picks together: both edges as two instances and two faces', () => {
    const card = buildSelectedFeatureCard(picksHighlight(wholeFeaturePicks(edges), features), features, null, []);
    expect(card?.count).toBe(2);
    expect(card?.faceCount).toBe(2);
    const across = buildSelectedFeatureCard(picksHighlight([{ featureId: 'edge-1', occurrenceIndex: 0 }, { featureId: 'hole-1', occurrenceIndex: 0 }], features), features, null, []);
    expect(across?.count).toBe(2);
    expect(across?.faceCount).toBe(3);
  });
});
