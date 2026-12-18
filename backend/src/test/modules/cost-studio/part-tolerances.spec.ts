import {
  MAX_TOLERANCE_GROUPS,
  partTolerances,
} from '../../../modules/cost-studio/part-tolerances';

const GRAPH = {
  feature_graph_v2: {
    metadata: {
      face_map: [0, 1, 2, 3, 4, 5].map((face_id) => ({
        face_id,
        tri_start: face_id,
        tri_count: 1,
      })),
    },
    features: [],
  },
};
const PROFILE = {
  process: 'Sand Casting',
  cost: 'priced' as const,
  note: 'A feature it leaves short is machined after casting and priced.',
};
const decision = (over: Record<string, unknown>) => ({
  featureType: 'SimpleHole',
  faceIds: [0],
  decision: 'held' as const,
  judgedAs: 'Sand Casting',
  operations: [],
  reason: 'diameter 0.5 within what sand casting holds',
  requirements: [{ category: 'diamTolerance', value: 0.5, source: 'cad_model' }],
  ...over,
});

describe("a part's tolerances for the chat", () => {
  it("groups features of one kind with the same requirements and outcome, what needs a look first, each with its features' faces", () => {
    const read = partTolerances(
      PROFILE,
      [
        decision({ faceIds: [0], featureKey: 'SimpleHole:a' }),
        decision({ faceIds: [1, 9], featureKey: null }),
        decision({
          faceIds: [2],
          featureKey: 'SimpleHole:c',
          decision: 'add_operation',
          operations: ['Drilling', 'Reaming'],
          reason: 'diameter 0.01 finer than sand casting holds',
          requirements: [
            {
              category: 'diamTolerance',
              value: 0.01,
              source: 'auto_detected',
              origin: { basis: 'native_pmi' },
            },
            {
              category: 'positionTolerance',
              value: 0.1,
              source: 'auto_detected',
              origin: { basis: 'engineer_approved' },
            },
          ],
        }),
        decision({
          featureType: 'PlanarFace',
          faceIds: [3],
          decision: 'needs_review',
          judgedAs: null,
          reason: 'No capability row for this feature.',
          requirements: [
            {
              category: 'roughness',
              value: 1.6,
              source: 'auto_detected',
              origin: { basis: 'drawing_note' },
            },
            { category: 'tolerance', value: 0.1, source: 'policy_uniform' },
          ],
        }),
        decision({
          featureType: 'PlanarFace',
          faceIds: [4],
          decision: 'no_requirement',
          requirements: [],
        }),
        decision({
          featureType: 'PlanarFace',
          faceIds: [5],
          decision: 'no_requirement',
          requirements: [],
        }),
      ],
      GRAPH,
    );
    expect(read).toEqual({
      judgedAs: 'Sand Casting',
      cost: 'priced',
      note: 'A feature it leaves short is machined after casting and priced.',
      unrequired: 2,
      groups: [
        {
          id: 't1',
          what: 'Simple holes',
          count: 1,
          required: [
            'diameter ±0.01 mm (model)',
            'position 0.1 mm (model, engineer approved)',
          ],
          madeBy: 'Sand Casting',
          verdict: 'operation',
          operations: ['Drilling', 'Reaming'],
          why: 'diameter 0.01 finer than sand casting holds',
          places: [[2]],
          featureKeys: ['SimpleHole:c'],
        },
        {
          id: 't2',
          what: 'Planar faces',
          count: 1,
          required: ['Ra 1.6 µm (drawing)', 'tolerance ±0.1 mm (policy)'],
          madeBy: null,
          verdict: 'review',
          operations: [],
          why: 'No capability row for this feature.',
          places: [[3]],
          featureKeys: [],
        },
        {
          id: 't3',
          what: 'Simple holes',
          count: 2,
          required: ['diameter ±0.5 mm (CAD model)'],
          madeBy: 'Sand Casting',
          verdict: 'held',
          operations: [],
          why: 'diameter 0.5 within what sand casting holds',
          places: [[0], [1]],
          featureKeys: ['SimpleHole:a'],
        },
      ],
    });
  });

  it('has no group where nothing is required, and counts those features', () => {
    expect(
      partTolerances(
        PROFILE,
        [decision({ decision: 'no_requirement', requirements: [] })],
        GRAPH,
      ),
    ).toMatchObject({ groups: [], unrequired: 1 });
    expect(partTolerances(PROFILE, [], GRAPH)).toMatchObject({
      groups: [],
      unrequired: 0,
    });
  });

  it("keeps a feature with no face the model draws in its group's count, without a place, and lists at most a page of groups", () => {
    expect(
      partTolerances(PROFILE, [decision({ faceIds: [9] })], GRAPH).groups[0],
    ).toMatchObject({ count: 1, places: [] });
    const many = Array.from({ length: MAX_TOLERANCE_GROUPS + 4 }, (_, index) =>
      decision({
        requirements: [{ category: 'flatness', value: index + 1, source: 'manual' }],
      }),
    );
    expect(partTolerances(PROFILE, many, GRAPH).groups).toHaveLength(
      MAX_TOLERANCE_GROUPS,
    );
  });

  it('writes each requirement as a drawing does, with its unit', () => {
    const one = (category: string) =>
      partTolerances(
        PROFILE,
        [decision({ requirements: [{ category, value: 2, source: 'manual' }] })],
        GRAPH,
      ).groups[0]?.required[0];
    expect(
      [
        'roughness',
        'roughnessRz',
        'tolerance',
        'diamTolerance',
        'positionTolerance',
        'bendAngleTolerance',
        'flatness',
        'profileOfSurface',
        'totalRunout',
      ].map(one),
    ).toEqual([
      'Ra 2 µm (entered)',
      'Rz 2 µm (entered)',
      'tolerance ±2 mm (entered)',
      'diameter ±2 mm (entered)',
      'position 2 mm (entered)',
      'bend angle ±2° (entered)',
      'flatness 2 mm (entered)',
      'profile of surface 2 mm (entered)',
      'total runout 2 mm (entered)',
    ]);
  });
});
