import { describe, expect, it } from 'vitest';

import {
  FACES_IN_NO_FEATURE_COLOR,
  facesInNoFeature,
  facesInNoFeatureHighlight,
  facesInNoFeatureShare,
} from '@/lib/features/faces-in-no-feature';
import type { FeatureGraph } from '@/lib/types/manufacturing';

const faceMap = (count: number) =>
  Array.from({ length: count }, (_, faceId) => ({
    face_id: faceId,
    tri_start: faceId * 2,
    tri_count: 2,
  }));

const bracket = {
  feature_graph_v2: {
    metadata: { face_map: faceMap(8) },
    features: [
      {
        id: 'hole',
        feature_type: 'SimpleHole',
        occurrences: [{ centroid: [0, 0, 0], face_ids: [2, 3] }],
      },
      {
        id: 'pocket',
        feature_type: 'PocketV2',
        occurrences: [
          { centroid: [0, 0, 0], face_ids: [4, 5] },
          { centroid: [0, 0, 0], face_ids: [5, 6] },
        ],
      },
    ],
  },
};

describe('facesInNoFeature', () => {
  it('the faces of the face map no feature owns: their ids, how many of how many, and their share', () => {
    expect(facesInNoFeature(bracket)).toEqual({
      faceIds: [0, 1, 7],
      count: 3,
      total: 8,
      share: 3 / 8,
    });
  });

  it('takes the stored analysis as the page holds it', () => {
    const stored = bracket as unknown as FeatureGraph;
    expect(facesInNoFeature(stored)?.count).toBe(3);
  });

  it('a face owned by several features or occurrences is owned once; the ids come out in order whatever the order of the face map', () => {
    const shuffled = {
      feature_graph_v2: {
        metadata: { face_map: [...faceMap(5)].reverse() },
        features: [
          { occurrences: [{ face_ids: [1, 2] }] },
          { occurrences: [{ face_ids: [2, 1] }, { face_ids: [1] }] },
        ],
      },
    };
    expect(facesInNoFeature(shuffled)).toEqual({
      faceIds: [0, 3, 4],
      count: 3,
      total: 5,
      share: 0.6,
    });
  });

  it('a face id a feature names that the face map does not have is ignored', () => {
    const graph = {
      feature_graph_v2: {
        metadata: { face_map: faceMap(3) },
        features: [{ occurrences: [{ face_ids: [0, 1, 2, 40, 41] }] }],
      },
    };
    expect(facesInNoFeature(graph)).toEqual({
      faceIds: [],
      count: 0,
      total: 3,
      share: 0,
    });
  });

  it('a face the mesh has no triangles for is not drawn: it is left out of both counts', () => {
    const graph = {
      feature_graph_v2: {
        metadata: {
          face_map: [...faceMap(3), { face_id: 3, tri_start: 6, tri_count: 0 }],
        },
        features: [{ occurrences: [{ face_ids: [0] }] }],
      },
    };
    expect(facesInNoFeature(graph)).toEqual({
      faceIds: [1, 2],
      count: 2,
      total: 3,
      share: 2 / 3,
    });
  });

  it('every face in a feature is zero of all of them, not nothing', () => {
    const graph = {
      feature_graph_v2: {
        metadata: { face_map: faceMap(2) },
        features: [{ occurrences: [{ face_ids: [0] }, { face_ids: [1] }] }],
      },
    };
    expect(facesInNoFeature(graph)).toEqual({
      faceIds: [],
      count: 0,
      total: 2,
      share: 0,
    });
  });

  it('an analysis that extracted no feature leaves every face out', () => {
    expect(
      facesInNoFeature({
        feature_graph_v2: { metadata: { face_map: faceMap(4) }, features: [] },
      }),
    ).toEqual({ faceIds: [0, 1, 2, 3], count: 4, total: 4, share: 1 });
    expect(
      facesInNoFeature({
        feature_graph_v2: {
          metadata: { face_map: faceMap(2) },
          features: [{}, { occurrences: [{}] }],
        },
      })?.count,
    ).toBe(2);
  });

  it('no analysis or no face map is nothing to show, not zero', () => {
    expect(facesInNoFeature(null)).toBeNull();
    expect(facesInNoFeature(undefined)).toBeNull();
    expect(facesInNoFeature({})).toBeNull();
    expect(facesInNoFeature({ feature_graph_v2: null })).toBeNull();
    expect(
      facesInNoFeature({
        feature_graph_v2: { features: bracket.feature_graph_v2.features },
      }),
    ).toBeNull();
    expect(
      facesInNoFeature({
        feature_graph_v2: { metadata: { face_map: [] }, features: [] },
      }),
    ).toBeNull();
    expect(
      facesInNoFeature({
        feature_graph_v2: { metadata: { face_map: null }, features: [] },
      }),
    ).toBeNull();
  });
});

describe('facesInNoFeatureHighlight', () => {
  it('names the faces for the viewer, one occurrence a face, placed from the mesh', () => {
    const highlight = facesInNoFeatureHighlight(facesInNoFeature(bracket));
    expect(highlight).toMatchObject({
      id: 'faces-in-no-feature:3',
      label: 'Faces in no feature',
      centroidFromFaces: true,
    });
    expect(highlight?.occurrences.map((occurrence) => occurrence.face_ids)).toEqual([
      [0],
      [1],
      [7],
    ]);
  });

  it('nothing to colour without an analysis, or when every face is in a feature', () => {
    expect(facesInNoFeatureHighlight(null)).toBeNull();
    expect(
      facesInNoFeatureHighlight({ faceIds: [], count: 0, total: 6, share: 0 }),
    ).toBeNull();
  });

  it('is painted in a colour no selected feature uses', () => {
    expect(['#d97706', '#f97316']).not.toContain(FACES_IN_NO_FEATURE_COLOR);
  });
});

describe('facesInNoFeatureShare', () => {
  it('a percentage to one decimal, with no decimal on a whole number', () => {
    expect(
      facesInNoFeatureShare({ faceIds: [0, 1, 7], count: 3, total: 8, share: 3 / 8 }),
    ).toBe('37.5%');
    expect(
      facesInNoFeatureShare({ faceIds: [0], count: 1, total: 3, share: 1 / 3 }),
    ).toBe('33.3%');
    expect(facesInNoFeatureShare({ faceIds: [0, 1], count: 2, total: 2, share: 1 })).toBe(
      '100%',
    );
  });
});
