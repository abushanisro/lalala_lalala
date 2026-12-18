import {
  MAX_CHECK_ITEMS,
  partDrawingCheck,
} from '../../../modules/cost-studio/part-drawing-check';

const GRAPH = {
  feature_graph_v2: {
    metadata: {
      face_map: [0, 1, 2, 3, 4, 5].map((face_id) => ({
        face_id,
        tri_start: face_id,
        tri_count: 1,
      })),
    },
    features: [
      {
        id: 'threads',
        feature_type: 'ThreadedHole',
        occurrences: [{ face_ids: [2] }, { face_ids: [3, 9] }],
      },
    ],
  },
};
const INSTANCES = [
  { instance: { key: 'SimpleHole:1', featureType: 'SimpleHole', faceIds: [4] } },
  { instance: { key: 'SimpleHole:2', featureType: 'SimpleHole', faceIds: [5, 9] } },
  { instance: { key: 'PlanarFace:1', featureType: 'PlanarFace', faceIds: [1] } },
  { instance: { key: null, featureType: 'PlanarFace', faceIds: [0] } },
];

const fact = (
  label: string,
  status: 'match' | 'mismatch' | 'drawing_only' | 'cad_only',
  drawingValue: string,
  cadValue: string,
  v2FeatureIds?: string[],
) => ({
  label,
  status,
  drawingValue,
  cadValue,
  message: `${label}: ${status}.`,
  ...(v2FeatureIds ? { v2FeatureIds } : {}),
});
const detected = (over: Record<string, unknown>) => ({
  origin: 'drawing',
  stated: 'Ø8 ±0.01',
  status: 'interpretable',
  reason: 'Two holes of 8 mm.',
  featureKeys: ['SimpleHole:1', 'SimpleHole:2'],
  labels: ['Hole 1', 'Hole 2'],
  ...over,
});
const NOTHING = { detected: [], conflicts: [], general: null };

describe("a part's drawing against its 3D model, for the chat", () => {
  it('gives each fact both files carry as the cost engine compared it, with the faces of the features it is about', () => {
    const check = partDrawingCheck(
      [
        fact('Thread count', 'mismatch', '4', '2', ['threads']),
        fact('Overall length', 'match', '120 mm', '120 mm'),
        fact('Bend count', 'cad_only', '—', '2'),
        fact('Sheet thickness', 'drawing_only', '2 mm', '—'),
      ],
      NOTHING,
      INSTANCES,
      GRAPH,
    );
    expect(check).toEqual({
      generalTolerance: null,
      items: [
        {
          id: 'c1',
          what: 'Thread count',
          drawing: '4',
          model: '2',
          outcome: 'mismatch',
          why: 'Thread count: mismatch.',
          places: [[2], [3]],
        },
        {
          id: 'c2',
          what: 'Sheet thickness',
          drawing: '2 mm',
          model: '—',
          outcome: 'only_drawing',
          why: 'Sheet thickness: drawing_only.',
          places: [],
        },
        {
          id: 'c3',
          what: 'Bend count',
          drawing: '—',
          model: '2',
          outcome: 'only_model',
          why: 'Bend count: cad_only.',
          places: [],
        },
        {
          id: 'c4',
          what: 'Overall length',
          drawing: '120 mm',
          model: '120 mm',
          outcome: 'match',
          why: 'Overall length: match.',
          places: [],
        },
      ],
    });
  });

  it("gives each tolerance the drawing states with the features it was placed on, or as one to place with the engine's reason", () => {
    const check = partDrawingCheck(
      [],
      {
        detected: [
          detected({}),
          detected({
            stated: 'flatness 0.05',
            status: 'review',
            reason: 'Read from the drawing, which ties it to no feature of the model.',
            featureKeys: [],
            labels: [],
          }),
          detected({ origin: 'model_pmi', stated: 'position 0.1' }),
          detected({ stated: '25 basic', status: 'not_a_requirement' }),
        ],
        conflicts: [],
        general: { text: 'ISO 2768-m' },
      },
      INSTANCES,
      GRAPH,
    );
    expect(check.generalTolerance).toBe('ISO 2768-m');
    expect(check.items).toEqual([
      {
        id: 'c1',
        what: 'flatness 0.05',
        drawing: 'flatness 0.05',
        model: 'not placed',
        outcome: 'to_place',
        why: 'Read from the drawing, which ties it to no feature of the model.',
        places: [],
      },
      {
        id: 'c2',
        what: 'Ø8 ±0.01',
        drawing: 'Ø8 ±0.01',
        model: 'Simple holes (2)',
        outcome: 'placed',
        why: 'Two holes of 8 mm.',
        places: [[4], [5]],
      },
    ]);
    const note = partDrawingCheck(
      [],
      {
        ...NOTHING,
        detected: [
          detected({
            stated: 'Ra 1.6 µm',
            featureKeys: ['SimpleHole:1', 'PlanarFace:1', 'SimpleHole:2'],
          }),
        ],
      },
      INSTANCES,
      GRAPH,
    );
    expect(note.items[0]).toMatchObject({
      model: 'Simple holes (2), Planar faces (1)',
      places: [[4], [1], [5]],
    });
  });

  it('gives a tolerance the drawing and the model state differently as a mismatch, with both values', () => {
    const check = partDrawingCheck(
      [],
      {
        detected: [],
        general: null,
        conflicts: [
          {
            characteristic: 'flatness',
            drawingMm: 0.05,
            modelMm: [0.1, 0.2],
            detail: 'The drawing states flatness 0.05 mm; the model states 0.1, 0.2 mm.',
          },
        ],
      },
      INSTANCES,
      GRAPH,
    );
    expect(check.items).toEqual([
      {
        id: 'c1',
        what: 'flatness',
        drawing: '0.05 mm',
        model: '0.1 mm, 0.2 mm',
        outcome: 'mismatch',
        why: 'The drawing states flatness 0.05 mm; the model states 0.1, 0.2 mm.',
        places: [],
      },
    ]);
  });

  it('has nothing where neither engine read anything, and lists at most a page of items, what needs a look kept', () => {
    expect(partDrawingCheck([], null, [], GRAPH)).toEqual({
      items: [],
      generalTolerance: null,
    });
    const many = [
      ...Array.from({ length: MAX_CHECK_ITEMS + 5 }, (_, n) =>
        fact(`Size ${n}`, 'match', '1 mm', '1 mm'),
      ),
      fact('Thread count', 'mismatch', '4', '2'),
    ];
    const check = partDrawingCheck(many, NOTHING, [], GRAPH);
    expect(check.items).toHaveLength(MAX_CHECK_ITEMS);
    expect(check.items[0]).toMatchObject({
      id: 'c1',
      what: 'Thread count',
      outcome: 'mismatch',
    });
  });

  it('points at nothing on a model that draws no face', () => {
    const check = partDrawingCheck(
      [fact('Thread count', 'match', '2', '2', ['threads'])],
      { ...NOTHING, detected: [detected({})] },
      INSTANCES,
      { feature_graph_v2: { features: GRAPH.feature_graph_v2.features } },
    );
    expect(check.items.map((item) => item.places)).toEqual([[], []]);
  });
});
