import { describe, expect, it } from 'vitest';

import type { ReviewablePmiRecord } from '@/lib/api/hooks/usePmiReview';
import {
  completedPicks,
  facesOfPicks,
  isPicksHighlight,
  looseFacesLike,
  picksHighlight,
  picksKey,
  picksOfHighlight,
  toggleGroup,
  togglePick,
  unpickedInstances,
  wholeFeaturePicks,
} from '@/lib/features/multi-pick';
import {
  buildLooseFacesCard,
  buildPicksCard,
  buildSelectedFeatureCard,
  looseFaceRows,
} from '@/lib/features/selected-feature-card';
import { describePmiRecord, noPmiReason, pmiOfFaces } from '@/lib/features/selection-pmi';
import type { FaceGraph, FeatureNodeV2 } from '@/lib/types/manufacturing';

const occurrence = (faces: number[], extra: Record<string, unknown> = {}) => ({
  centroid: [0, 0, 0] as [number, number, number],
  face_ids: faces,
  ...extra,
});
const edges = {
  id: 'edge-1',
  feature_type: 'Edge',
  variant: 'countersink',
  diameter_mm: 15.2,
  occurrences: [
    occurrence([3], { material_removed_mm3: 258.4 }),
    occurrence([7], { material_removed_mm3: 258.4 }),
  ],
} as unknown as FeatureNodeV2;
const hole = {
  id: 'hole-1',
  feature_type: 'SimpleHole',
  diameter_mm: 6,
  occurrences: [occurrence([11, 12])],
} as unknown as FeatureNodeV2;
const features = [edges, hole];

const faceGraph = {
  face_attributes: Object.assign([], {
    20: {
      surface_type: 'Plane',
      area_mm2: 66.2,
      centroid: [0.5, 2.1, 40.7],
      reversed: false,
      normal: [0, 1, 0],
    },
    21: {
      surface_type: 'Plane',
      area_mm2: 66.2,
      centroid: [0.5, -2.1, 40.7],
      reversed: false,
      normal: [0, -1, 0],
    },
    22: {
      surface_type: 'Plane',
      area_mm2: 12,
      centroid: [0, 0, 50],
      reversed: false,
      normal: [0, 0, 1],
    },
    23: {
      surface_type: 'Cylinder',
      area_mm2: 90,
      centroid: [0, 0, 10],
      reversed: false,
      axis: [0, 0, 1],
      radius_mm: 4,
    },
  }),
  edge_graph: [],
} as unknown as FaceGraph;
const looseFaces = [20, 21, 22, 23];

const record = (over: Partial<ReviewablePmiRecord>): ReviewablePmiRecord => ({
  id: 'r',
  annotationRef: 'a',
  recordType: 'dimension',
  dimensionType: 'diameter',
  characteristic: null,
  nominalMm: 15.2,
  unit: 'mm',
  limits: { lowerMm: -0.05, upperMm: 0.1, minMm: 15.15, maxMm: 15.3 },
  zoneMm: null,
  datumRefs: null,
  datumLetter: null,
  source: 'native_pmi',
  status: 'verified',
  automationReady: true,
  automationBasis: 'native_pmi',
  checks: [],
  reasons: [],
  cadFeature: null,
  decodedText: null,
  glyphMatch: null,
  faceIds: [3],
  association: 'face',
  fingerprint: null,
  datumRefsFingerprint: null,
  reviewState: 'verified',
  review: null,
  datumRefsReviewState: null,
  datumRefsReview: null,
  datumRefsAutomationReady: false,
  ...over,
});

describe('several feature instances picked on the model', () => {
  it('a modifier click adds an instance, and takes it back when it is already picked', () => {
    const one = togglePick([], { featureId: 'edge-1', occurrenceIndex: 0 });
    const two = togglePick(one, { featureId: 'edge-1', occurrenceIndex: 1 });
    expect(two).toEqual([
      { featureId: 'edge-1', occurrenceIndex: 0 },
      { featureId: 'edge-1', occurrenceIndex: 1 },
    ]);
    expect(togglePick(two, { featureId: 'edge-1', occurrenceIndex: 0 })).toEqual([
      { featureId: 'edge-1', occurrenceIndex: 1 },
    ]);
  });

  it('the whole feature is every one of its instances', () => {
    expect(wholeFeaturePicks(edges)).toEqual([
      { featureId: 'edge-1', occurrenceIndex: 0 },
      { featureId: 'edge-1', occurrenceIndex: 1 },
    ]);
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
    const lit = picksHighlight(
      [
        { featureId: 'edge-1', occurrenceIndex: 0 },
        { featureId: 'hole-1', occurrenceIndex: 0 },
      ],
      features,
    );
    expect(lit?.occurrences.map((o) => o.face_ids)).toEqual([[3], [11, 12]]);
    expect(lit?.diameter_mm).toBeUndefined();
    expect(lit?.feature_type).toBe('PlanarFace');
  });

  it('a pick that names no existing instance is left out; none at all is no highlight', () => {
    expect(
      picksHighlight([{ featureId: 'edge-1', occurrenceIndex: 9 }], features),
    ).toBeNull();
    expect(
      picksHighlight(
        [
          { featureId: 'gone', occurrenceIndex: 0 },
          { featureId: 'hole-1', occurrenceIndex: 0 },
        ],
        features,
      )?.occurrences,
    ).toHaveLength(1);
    expect(isPicksHighlight('edge-1')).toBe(false);
  });

  it('the card on the viewer reads the picks together: both edges as two instances and two faces, their volume added up', () => {
    const card = buildSelectedFeatureCard(
      picksHighlight(wholeFeaturePicks(edges), features),
      features,
      null,
      [],
    );
    expect(card?.count).toBe(2);
    expect(card?.faceCount).toBe(2);
    const facts = Object.fromEntries((card?.facts ?? []).map((f) => [f.label, f.value]));
    expect(facts).toMatchObject({ Removed: '258.4 mm³', 'Total removed': '516.8 mm³' });
    const across = buildSelectedFeatureCard(
      picksHighlight(
        [
          { featureId: 'edge-1', occurrenceIndex: 0 },
          { featureId: 'hole-1', occurrenceIndex: 0 },
        ],
        features,
      ),
      features,
      null,
      [],
    );
    expect(across?.count).toBe(2);
    expect(across?.faceCount).toBe(3);
  });

  it('one instance alone shows no total: there is nothing to add up', () => {
    const card = buildSelectedFeatureCard(
      picksHighlight([{ featureId: 'edge-1', occurrenceIndex: 0 }], features),
      features,
      null,
      [],
    );
    expect((card?.facts ?? []).map((f) => f.label)).not.toContain('Total removed');
  });
});

describe('a row of the process tree added to the picks', () => {
  it('a highlight stands for every instance it lights in full', () => {
    expect(
      picksOfHighlight(
        { occurrences: [{ face_ids: [3] }, { face_ids: [7] }, { face_ids: [11] }] },
        features,
      ),
    ).toEqual(wholeFeaturePicks(edges));
    expect(picksOfHighlight(null, features)).toEqual([]);
  });

  it('a modifier click on the row adds what is missing, and takes all back when all are picked', () => {
    const first = [{ featureId: 'edge-1', occurrenceIndex: 0 }];
    const all = toggleGroup(first, wholeFeaturePicks(edges));
    expect(all).toEqual(wholeFeaturePicks(edges));
    expect(
      toggleGroup(
        [...all, { featureId: 'hole-1', occurrenceIndex: 0 }],
        wholeFeaturePicks(edges),
      ),
    ).toEqual([{ featureId: 'hole-1', occurrenceIndex: 0 }]);
  });
});

describe('faces in no feature picked together', () => {
  it('a face joins the picks beside feature instances, and both are lit as one selection', () => {
    const picks = togglePick(togglePick([{ faceId: 20 }], { faceId: 21 }), {
      featureId: 'hole-1',
      occurrenceIndex: 0,
    });
    expect(picksKey(picks)).toBe('face#20,face#21,hole-1#0');
    expect(picksHighlight(picks, features)?.occurrences.map((o) => o.face_ids)).toEqual([
      [20],
      [21],
      [11, 12],
    ]);
    expect(facesOfPicks(picks, features)).toEqual([20, 21, 11, 12]);
    expect(togglePick(picks, { faceId: 20 })).toHaveLength(2);
    expect(
      completedPicks(
        [{ featureId: 'edge-1', occurrenceIndex: 0 }, { faceId: 20 }],
        features,
      ),
    ).toEqual([...wholeFeaturePicks(edges), { faceId: 20 }]);
  });

  it('"select all" for a flat face is every flat face in no feature, not the round ones', () => {
    expect(looseFacesLike([20], faceGraph, looseFaces)).toEqual([20, 21, 22]);
    expect(looseFacesLike([20, 23], faceGraph, looseFaces)).toEqual([20, 21, 22, 23]);
    expect(looseFacesLike([20], null, looseFaces)).toEqual([]);
  });

  it('the card counts the faces and adds their area up; each area is one value or a range', () => {
    const two = buildLooseFacesCard([20, 21], faceGraph);
    expect(two?.title).toBe('Flat faces');
    expect(two?.subtitle).toBe('2 faces');
    expect(Object.fromEntries((two?.facts ?? []).map((f) => [f.label, f.value]))).toEqual(
      { Area: '66.2 mm²', 'Total area': '132.4 mm²', Faces: '+Y; −Y' },
    );
    const mixed = buildLooseFacesCard([20, 22, 23], faceGraph);
    expect(mixed?.title).toBe('Flat, Cylindrical faces');
    expect(
      Object.fromEntries((mixed?.facts ?? []).map((f) => [f.label, f.value])),
    ).toMatchObject({ Ø: '8.00 mm', Area: '12.0 – 90.0 mm²', 'Total area': '168.2 mm²' });
  });

  it('one face alone keeps the single-face card', () => {
    expect(buildLooseFacesCard([20], faceGraph)?.subtitle).toBe('Face 20');
  });

  it('features and faces picked together are one card: the features lead, the other faces add their count and area', () => {
    const card = buildPicksCard(
      [...wholeFeaturePicks(edges), { faceId: 20 }, { faceId: 21 }],
      features,
      faceGraph,
      [],
    );
    expect(card?.title).toBe('Edges + 2 faces');
    expect(card?.count).toBe(2);
    expect(card?.faceCount).toBe(4);
    expect(card?.facts.at(-1)).toEqual({
      label: 'Area of 2 faces in no feature',
      value: '132.4 mm²',
    });
  });

  it('the Selected tab lists each face with what was measured on it', () => {
    expect(looseFaceRows([20, 23, 99], faceGraph)).toEqual([
      { faceId: 20, surface: 'Flat', areaMm2: 66.2, direction: '+Y' },
      {
        faceId: 23,
        surface: 'Cylindrical',
        areaMm2: 90,
        diameterMm: 8,
        direction: 'axis +Z',
      },
    ]);
  });
});

describe('the PMI on the selected faces', () => {
  const diameter = record({ id: 'd1' });
  const position = record({
    id: 'g1',
    recordType: 'gdt',
    characteristic: 'position',
    zoneMm: 0.15,
    datumRefs: ['A', 'B'],
    faceIds: [7],
    limits: null,
    nominalMm: null,
  });
  const datum = record({
    id: 'dA',
    recordType: 'datum',
    datumLetter: 'A',
    faceIds: [20],
  });
  const decoded = record({
    id: 'd2',
    source: 'decoded_graphics',
    reviewState: 'awaiting_review',
    faceIds: [11],
    limits: { lowerMm: -0.25, upperMm: 0.25, minMm: 5.75, maxMm: 6.25 },
    nominalMm: 6,
  });
  const records = [diameter, position, datum, decoded];

  it('says what each record states, in words', () => {
    expect(describePmiRecord(diameter)).toBe(
      'Diameter 15.2 +0.1/−0.05 mm (15.15 – 15.3)',
    );
    expect(describePmiRecord(position)).toBe('Position 0.15 mm | A-B');
    expect(describePmiRecord(datum)).toBe('Datum A');
    expect(describePmiRecord(decoded)).toBe('Diameter 6 ±0.25 mm (5.75 – 6.25)');
  });

  it('lists the records naming any selected face: both edges give the dimension and the tolerance', () => {
    const pmi = pmiOfFaces(records, [3, 7]);
    expect(pmi.lines.map((l) => l.id)).toEqual(['d1', 'g1']);
    expect(pmi.lines.every((l) => l.state === 'native' && !l.needsReview)).toBe(true);
    expect(pmiOfFaces(records, [11]).lines[0]).toMatchObject({
      state: 'review',
      needsReview: true,
    });
  });

  it('says why there is nothing rather than showing a blank', () => {
    expect(noPmiReason(pmiOfFaces(records, [99]))).toBe(
      "None of the part's 4 PMI records name these faces.",
    );
    expect(noPmiReason(pmiOfFaces([], [3]))).toMatch(/^No PMI was read for this part/);
  });

  it('the card carries the PMI of every face picked, features and loose faces alike', () => {
    const card = buildPicksCard(
      [...wholeFeaturePicks(edges), { faceId: 20 }],
      features,
      faceGraph,
      [],
      records,
    );
    expect(card?.pmi?.lines.map((l) => l.id)).toEqual(['d1', 'g1', 'dA']);
    expect(buildSelectedFeatureCard(edges, features, null, [])?.pmi).toBeUndefined();
  });
});
