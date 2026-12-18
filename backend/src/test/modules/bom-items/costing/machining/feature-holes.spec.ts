import { liveToolHoles } from '../../../../../modules/bom-items/costing/machining/capability/live-tooling';
import {
  occurrenceByFace,
  occurrencesOfFaces,
} from '../../../../../modules/bom-items/costing/machining/feature-occurrences';
import {
  drawingThreadsOf,
  holeGroupsOfFeatures,
  mergeThreads,
  normalizeThreadSpecs,
  tappedHolesOfFeatures,
  tappedHolesOfGraph,
  threadedHolesToCompare,
  type MachiningFeatureLike,
} from '../../../../../modules/bom-items/costing/machining/feature-holes';
import {
  timeHoleGroups,
  timeThreadGroups,
} from '../../../../../modules/bom-items/costing/multi-spindle/multi-spindle-cost.service';
import { multiSpindleWork } from '../../../../../modules/bom-items/costing/multi-spindle/multi-spindle-work';

const SHAFT: MachiningFeatureLike[] = [
  {
    type: 'SimpleHole',
    variant: 'cross',
    params: {
      centroid: [0, -7.5, 0],
      depth_mm: 4.518,
      ld_ratio: 1.79,
      angle_deg: 5.2,
      diameter_mm: 2.529,
      distance_from_axis_mm: 0.003,
    },
  },
  {
    type: 'SimpleHole',
    variant: 'cross',
    params: {
      centroid: [0, -20.5, 0],
      depth_mm: 3.516,
      ld_ratio: 1.39,
      angle_deg: 5.2,
      diameter_mm: 2.529,
      distance_from_axis_mm: 0.003,
    },
  },
  {
    type: 'SimpleHole',
    variant: 'cross',
    params: {
      centroid: [0, -16.5, 6.8],
      depth_mm: 1.976,
      ld_ratio: 0.49,
      angle_deg: 270,
      diameter_mm: 4,
      distance_from_axis_mm: 6.8,
    },
  },
  {
    type: 'SimpleHole',
    variant: 'cross',
    params: {
      centroid: [0, -10.5, 6.8],
      depth_mm: 2.98,
      ld_ratio: 0.74,
      angle_deg: 270,
      diameter_mm: 4,
      distance_from_axis_mm: 6.8,
    },
  },
  {
    type: 'SimpleHole',
    variant: 'pcd_pattern',
    params: {
      pcd_mm: 8,
      depth_mm: 5.012,
      tap_spec: 'M2×0.4',
      hole_type: 'tapped',
      hole_count: 2,
      hole_diameter_mm: 1.6,
    },
  },
  {
    type: 'SimpleHole',
    variant: 'through',
    params: {
      centroid: [0, -5, 0],
      depth_mm: 25.051,
      ld_ratio: 4.18,
      deep_hole: true,
      diameter_mm: 6,
      distance_from_axis_mm: 0.003,
    },
  },
];
const noOccurrences = () => [];

describe('holeGroupsOfFeatures', () => {
  it('drills a bolt circle as its holes: hole_count holes of hole_diameter_mm at its depth', () => {
    expect(holeGroupsOfFeatures(SHAFT, noOccurrences)).toEqual([
      { diameter_mm: 2.5, count: 2, depth_mm: 4.518 },
      { diameter_mm: 4, count: 2, depth_mm: 2.98 },
      { diameter_mm: 1.6, count: 2, depth_mm: 5.012 },
      { diameter_mm: 6, count: 1, depth_mm: 25.051 },
    ]);
  });

  it('a bolt circle of radial holes the recognizer gives no depth stays without one (drilling names it, nothing is assumed)', () => {
    expect(
      holeGroupsOfFeatures(
        [
          {
            type: 'SimpleHole',
            variant: 'pcd_pattern',
            params: { pcd_mm: 20, hole_count: 4, hole_diameter_mm: 3 },
          },
        ],
        noOccurrences,
      ),
    ).toEqual([{ diameter_mm: 3, count: 4 }]);
  });
});

describe('threadedHolesToCompare', () => {
  it("counts the threaded holes and names the part's own features they are, each once, by the faces they share", () => {
    const byFace = occurrenceByFace([
      {
        id: 'SimpleHole-threaded_d2.5_c2',
        occurrences: [{ face_ids: [1, 11] }, { face_ids: [2, 12] }],
      },
      { id: 'SimpleHole-threaded_d6.8_c1', occurrences: [{ face_ids: [5, 15] }] },
      { id: 'SimpleHole-blind_d12.0_c1', occurrences: [{ face_ids: [7, 17] }] },
    ]);
    const hole = (
      id: string,
      variant: string,
      face_ids: number[],
    ): MachiningFeatureLike =>
      ({ id, type: 'SimpleHole', variant, face_ids }) as MachiningFeatureLike;
    const features = [
      hole('bore_0', 'threaded', [1, 11]),
      hole('bore_1', 'threaded', [2, 12]),
      hole('bore_2', 'threaded', [5, 15]),
      hole('bore_3', 'blind', [7, 17]),
    ];
    expect(
      threadedHolesToCompare(features, (faceIds) => occurrencesOfFaces(faceIds, byFace)),
    ).toEqual({
      count: 3,
      featureIds: ['SimpleHole-threaded_d2.5_c2', 'SimpleHole-threaded_d6.8_c1'],
    });
  });

  it("still counts a threaded hole whose faces are in no feature of the part's analysis, and names nothing for it", () => {
    expect(
      threadedHolesToCompare(
        [
          { type: 'SimpleHole', variant: 'threaded', face_ids: [9] },
          { type: 'Pocket', variant: 'threaded' },
        ],
        noOccurrences,
      ),
    ).toEqual({ count: 1, featureIds: [] });
  });
});

describe('tappedHolesOfFeatures', () => {
  it('taps a tapped bolt circle: its thread, its holes and their depth, all with a live tool (off the turning centreline)', () => {
    expect(tappedHolesOfFeatures(SHAFT, noOccurrences)).toEqual([
      {
        size: 'M2×0.4',
        count: 2,
        depthMm: 5.012,
        drillMm: 1.6,
        isThrough: false,
        occurrences: [],
        liveCount: 2,
      },
    ]);
  });

  it('taps a cross hole the recognizer found tapped (its thread a param, the hole still cross), radially with a live tool', () => {
    const tappedCross = SHAFT.map((f) =>
      f.variant === 'cross' && f.params?.diameter_mm === 2.529
        ? {
            ...f,
            params: { ...f.params, spec: 'M3×0.5', detection: 'geometry_heuristic' },
          }
        : f,
    );
    expect(tappedHolesOfFeatures(tappedCross, noOccurrences)).toEqual([
      {
        size: 'M3×0.5',
        count: 1,
        depthMm: 4.518,
        drillMm: 2.529,
        isThrough: false,
        occurrences: [],
        liveCount: 1,
      },
      {
        size: 'M3×0.5',
        count: 1,
        depthMm: 3.516,
        drillMm: 2.529,
        isThrough: false,
        occurrences: [],
        liveCount: 1,
      },
      {
        size: 'M2×0.4',
        count: 2,
        depthMm: 5.012,
        drillMm: 1.6,
        isThrough: false,
        occurrences: [],
        liveCount: 2,
      },
    ]);
    expect(tappedHolesOfFeatures(SHAFT, noOccurrences).map((t) => t.size)).toEqual([
      'M2×0.4',
    ]);
  });

  it('a threaded hole on the centreline is tapped from an end slide, one off it with a live tool', () => {
    const threaded = (distance: number): MachiningFeatureLike => ({
      type: 'SimpleHole',
      variant: 'threaded',
      params: {
        spec: 'M5x0.8',
        depth_mm: 8,
        distance_from_axis_mm: distance,
        through: false,
      },
    });
    expect(
      tappedHolesOfFeatures([threaded(0.002), threaded(6)], noOccurrences).map(
        (t) => t.liveCount,
      ),
    ).toEqual([0, 1]);
  });
});

describe('tappedHolesOfGraph: a part with no machining features', () => {
  const chassis = [
    {
      id: 'SimpleHole-through_d2.5_c3',
      feature_type: 'SimpleHole',
      variant: 'through',
      diameter_mm: 2.5,
      occurrences: [
        { face_ids: [2], tapped: true, spec: 'M3×0.5' },
        { face_ids: [5], tapped: true, spec: 'M3×0.5' },
        { face_ids: [7] },
      ],
    },
    {
      id: 'SimpleHole-through_d3.2_c2',
      feature_type: 'SimpleHole',
      variant: 'through',
      diameter_mm: 3.2,
      occurrences: [
        { face_ids: [0], tapped: true, spec: 'M4×0.7' },
        { face_ids: [1], tapped: true, spec: 'M4×0.7' },
      ],
    },
    {
      id: 'SimpleHole-perforated_d1.6_c1',
      feature_type: 'SimpleHole',
      variant: 'perforated',
      occurrences: [{ face_ids: [19] }],
    },
  ];

  it('taps the occurrences the engine marked tapped, by feature and size, with the occurrences to light and no live tool', () => {
    expect(tappedHolesOfGraph(chassis)).toEqual([
      {
        size: 'M3×0.5',
        count: 2,
        isThrough: true,
        liveCount: 0,
        drillMm: 2.5,
        occurrences: [
          { featureId: 'SimpleHole-through_d2.5_c3', occurrenceIndex: 0 },
          { featureId: 'SimpleHole-through_d2.5_c3', occurrenceIndex: 1 },
        ],
      },
      {
        size: 'M4×0.7',
        count: 2,
        isThrough: true,
        liveCount: 0,
        drillMm: 3.2,
        occurrences: [
          { featureId: 'SimpleHole-through_d3.2_c2', occurrenceIndex: 0 },
          { featureId: 'SimpleHole-through_d3.2_c2', occurrenceIndex: 1 },
        ],
      },
    ]);
  });

  it('a blind hole carries its deepest depth; a hole with a spec the engine did not mark tapped is not tapped', () => {
    const casting = [
      {
        id: 'simple_hole_blind',
        feature_type: 'SimpleHole',
        variant: 'blind',
        occurrences: [
          { face_ids: [1], tapped: true, spec: 'M3×0.5', depth_mm: 6.2 },
          { face_ids: [2], tapped: true, spec: 'M3×0.5', depth_mm: 7.5 },
          { face_ids: [3], spec: 'M3×0.5' },
        ],
      },
    ];
    expect(tappedHolesOfGraph(casting)).toEqual([
      {
        size: 'M3×0.5',
        count: 2,
        depthMm: 7.5,
        isThrough: false,
        liveCount: 0,
        occurrences: [
          { featureId: 'simple_hole_blind', occurrenceIndex: 0 },
          { featureId: 'simple_hole_blind', occurrenceIndex: 1 },
        ],
      },
    ]);
  });

  it('merged with a drawing that calls out the same size: the holes of the model are tapped, plus the other sizes of the drawing', () => {
    const merged = normalizeThreadSpecs(
      mergeThreads(
        [
          { size: 'M3', count: 1 },
          { size: 'M6', count: 4 },
        ],
        tappedHolesOfGraph(chassis),
      ),
    );
    expect(merged.map((t) => [t.size, t.count]).sort()).toEqual([
      ['M3', 2],
      ['M4', 2],
      ['M6', 4],
    ]);
  });

  it('nothing for a part with no analysis', () => {
    expect(tappedHolesOfGraph(undefined)).toEqual([]);
    expect(
      tappedHolesOfGraph([
        { id: 'x', feature_type: 'Void', occurrences: [{ tapped: true, spec: 'M3' }] },
      ]),
    ).toEqual([]);
  });
});

describe('normalizeThreadSpecs', () => {
  it('groups by size with the pitch from the spec, and adds up the live-tool threads', () => {
    expect(
      normalizeThreadSpecs([
        {
          size: 'M2×0.4',
          count: 2,
          depthMm: 5.012,
          isThrough: false,
          occurrences: [],
          liveCount: 2,
        },
        { size: 'm2x0.4 - 6H', count: 1, depthMm: 5, isThrough: false, liveCount: 0 },
      ]),
    ).toEqual([
      {
        size: 'M2',
        count: 3,
        pitchMm: 0.4,
        depthMm: 5.01,
        isThrough: false,
        liveCount: 2,
      },
    ]);
  });

  it('drawing threads carry no geometry: no live-tool count; a size given as spec and a count given as text are read', () => {
    expect(normalizeThreadSpecs([{ size: 'M6', count: 4 }])).toEqual([
      { size: 'M6', count: 4 },
    ]);
    expect(normalizeThreadSpecs([{ spec: 'M8x1.25', count: '2' }])).toEqual([
      { size: 'M8', count: 2, pitchMm: 1.25 },
    ]);
  });
});

describe('the shaft on a multi-spindle', () => {
  it('drills and taps the bolt circle with the live tool, and leaves nothing untimed', () => {
    const holes = timeHoleGroups({
      groups: holeGroupsOfFeatures(SHAFT, noOccurrences),
      liveHoles: liveToolHoles(SHAFT),
      drill: (_d, depth, n) =>
        depth == null
          ? { sec: null, missing: ['Drilling: Hole Depth'] }
          : { sec: depth * n, missing: [] },
    });
    const threads = timeThreadGroups({
      threads: normalizeThreadSpecs(tappedHolesOfFeatures(SHAFT, noOccurrences)),
      tap: (_t, n) => ({ sec: 1.5 * n, missing: [] }),
    });
    const w = multiSpindleWork({
      lines: [],
      liveMilling: [],
      holes,
      threads,
      partLengthMm: 25.5,
      partVolumeMm3: 2038.34,
      turned: [{ diameterMm: 14, lengthMm: 25.5 }],
      barSectionAreaMm2: (Math.PI / 4) * 15.875 ** 2,
      stockLengthMm: 26.29,
    });
    expect(w.gaps).toEqual([]);
    expect(w.ops.map((o) => [o.name, o.slide])).toEqual([
      ['Live-tool drilling Ø2.5 mm x 2', 'live'],
      ['Live-tool drilling Ø4 mm x 2', 'live'],
      ['Live-tool drilling Ø1.6 mm x 2', 'live'],
      ['Drilling Ø6 mm x 1', 'end'],
      ['Live-tool tapping M2 x 2', 'live'],
    ]);
  });
});

describe("mergeThreads: the drawing's threads and the CAD's tapped holes together, size by size", () => {
  const cad = [
    {
      size: 'M3×0.5',
      count: 2,
      depthMm: 24.018,
      occurrences: [{ featureId: 'h1', occurrenceIndex: 0 }],
    },
    { size: 'M3×0.5', count: 2, depthMm: 5.418 },
    { size: 'M3×0.5', count: 2, depthMm: 6.418 },
    { size: 'M4×0.7', count: 2, depthMm: 2.773 },
  ];

  it("a size both name is the CAD's holes: their count, their depth, the holes to light", () => {
    const [m3, m4] = mergeThreads([{ size: 'M3', count: 1, pitchMm: 0.5 }], cad);
    expect(m3).toMatchObject({
      size: 'M3',
      count: 6,
      pitchMm: 0.5,
      occurrences: [{ featureId: 'h1', occurrenceIndex: 0 }],
    });
    expect(m3!.depthMm).toBeCloseTo((24.018 + 5.418 + 6.418) / 3, 2);
    expect(m4).toMatchObject({ size: 'M4', count: 2, depthMm: 2.77, pitchMm: 0.7 });
  });

  it("the drawing's pitch is kept where the CAD states none; a size only the drawing names keeps the drawing's thread", () => {
    const [m3, m8] = mergeThreads(
      [
        { size: 'M3', count: 1, pitchMm: 0.35 },
        { size: 'M8', count: 4 },
      ],
      [{ size: 'M3', count: 2, depthMm: 6 }],
    );
    expect(m3).toMatchObject({ size: 'M3', count: 2, depthMm: 6, pitchMm: 0.35 });
    expect(m8).toMatchObject({ size: 'M8', count: 4 });
    expect(m8!.depthMm).toBeUndefined();
  });

  it("no drawing: the CAD's holes as they are; no CAD holes: the drawing's threads", () => {
    expect(mergeThreads([], cad).map((t) => [t.size, t.count])).toEqual([
      ['M3', 6],
      ['M4', 2],
    ]);
    expect(
      mergeThreads([{ size: 'M5', count: 3 }], []).map((t) => [t.size, t.count]),
    ).toEqual([['M5', 3]]);
  });
});

describe("drawingThreadsOf: the drawing's thread callouts as stored", () => {
  it('normalises size, count and pitch, and keeps what a callout states of its kind, class and length', () => {
    expect(
      drawingThreadsOf({
        threads: [
          {
            size: 'M12',
            pitch: 1.75,
            count: 1,
            countStated: false,
            pitchStated: true,
            toleranceClass: '6g',
            threadKind: 'external',
            lengthMm: 15,
          },
          {
            spec: ' M3 ',
            count: '6',
            pitch: 0.5,
            toleranceClass: null,
            threadKind: null,
            lengthMm: null,
          },
          {
            size: '1/4-20',
            tpi: 20,
            count: 2,
            toleranceClass: '2B',
            threadKind: 'internal',
          },
        ],
      }),
    ).toEqual([
      {
        size: 'M12',
        count: 1,
        pitchMm: 1.75,
        pitchStated: true,
        threadKind: 'external',
        toleranceClass: '6g',
        lengthMm: 15,
      },
      { size: 'M3', count: 6, pitchMm: 0.5 },
      { size: '1/4-20', count: 2, threadKind: 'internal', toleranceClass: '2B' },
    ]);
  });

  it('a count it does not give is 1; an unknown kind is not kept; no drawing, no threads', () => {
    expect(
      drawingThreadsOf({ threads: [{ size: 'M5', threadKind: 'sideways' }] }),
    ).toEqual([{ size: 'M5', count: 1 }]);
    expect(drawingThreadsOf(null)).toEqual([]);
    expect(drawingThreadsOf({})).toEqual([]);
  });
});
