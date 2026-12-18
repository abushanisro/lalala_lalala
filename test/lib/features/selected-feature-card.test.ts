import { describe, it, expect } from 'vitest';

import {
  buildFaceCard,
  buildSelectedFeatureCard,
  shownPickedInstance,
} from '@/lib/features/selected-feature-card';
import type { FaceGraph, FeatureNodeV2 } from '@/lib/types/manufacturing';

const feat = (
  id: string,
  type: string,
  variant: string,
  occurrences: object[],
  extra: object = {},
): FeatureNodeV2 =>
  ({
    id,
    feature_type: type,
    variant,
    occurrences: occurrences.map((o) => ({ centroid: [0, 0, 0], face_ids: [], ...o })),
    ...extra,
  }) as unknown as FeatureNodeV2;

const tapped = feat(
  't',
  'SimpleHole',
  'threaded',
  [
    {
      face_ids: [1, 2],
      spec: 'M3×0.5',
      depth_mm: 6,
      ld_ratio: 1.875,
      tool_axis: [0, -1, 0],
      min_wall_mm: 1.25,
      extents_mm: [3.2, 3.2, 6],
    },
    {
      face_ids: [3, 4],
      spec: 'M3×0.5',
      depth_mm: 8,
      ld_ratio: 2.5,
      tool_axis: [0, -1, 0],
      min_wall_mm: 1.25,
      extents_mm: [3.2, 3.2, 8],
    },
  ],
  { diameter_mm: 3.2, canonical_operation: 'Tapping // SimpleHole' },
);
const pocket = feat(
  'p',
  'PocketV2',
  'default',
  [
    {
      face_ids: [10, 11, 12],
      extents_mm: [41.5, 41.5, 0],
      depth_mm: 6.25,
      corner_radius_mm: 2,
      material_removed_mm3: 3313.9,
      tool_axis: [0, -1, 0],
    },
    { face_ids: [13], extents_mm: [20, 10, 0], depth_mm: 4, tool_axis: [0, 1, 0] },
  ],
  { canonical_operation: 'Rough Milling // PocketV2' },
);
const features = [tapped, pocket];

const lines = [
  {
    process: 'Milling',
    machineName: 'VMC',
    hourlyRate: 36,
    featureBreakdown: [
      { name: 'Tapping M3', timeSec: 20, count: 2, featureIds: ['t'] },
      { name: 'Rough pocket', timeSec: 100, count: 1, featureIds: ['p'] },
    ],
  },
];

describe('buildSelectedFeatureCard', () => {
  it('a selected group shows every instance: one value where they agree, the range where they differ', () => {
    const card = buildSelectedFeatureCard(tapped, features, null, lines);
    expect(card).toMatchObject({
      title: 'Simple holes',
      variant: 'threaded',
      count: 2,
      faceCount: 4,
      operations: ['Tapping'],
    });
    const facts = Object.fromEntries((card?.facts ?? []).map((f) => [f.label, f.value]));
    expect(facts).toMatchObject({
      Ø: '3.20 mm',
      Thread: 'M3×0.5',
      Depth: '6.00 – 8.00 mm',
      'Min wall': '1.25 mm',
    });
    expect(facts).not.toHaveProperty('Depth : Ø');
    expect(facts).not.toHaveProperty('Tool axis');
    expect(facts).not.toHaveProperty('Length');
    expect(card?.cost).toEqual({ timeSec: 20, cost: 0.2, allInstances: 2 });
  });

  it('a face picked on the model narrows the card to the instance that owns it', () => {
    const picked = { id: 'v2:occ:t#1', occurrences: [{ face_ids: [3, 4] }] };
    const card = buildSelectedFeatureCard(picked, features, null, lines);
    expect(card).toMatchObject({ title: 'Simple hole', count: 1, faceCount: 2 });
    expect(card?.facts.find((f) => f.label === 'Depth')?.value).toBe('8.00 mm');
    expect(card?.cost?.allInstances).toBe(2);
  });

  it("an instance picked inside the highlight (the viewer's own pick) narrows it the same way", () => {
    const card = buildSelectedFeatureCard(tapped, features, 0, lines);
    expect(card).toMatchObject({ count: 1, faceCount: 2 });
    expect(card?.facts.find((f) => f.label === 'Depth')?.value).toBe('6.00 mm');
  });

  it('a feature with no diameter shows its length and width; values the engine did not report are left out', () => {
    const card = buildSelectedFeatureCard(pocket, features, null, lines);
    const labels = (card?.facts ?? []).map((f) => f.label);
    expect(card).toMatchObject({
      title: 'Pockets',
      variant: null,
      count: 2,
      operations: ['Rough Milling'],
    });
    expect(labels).not.toContain('Tool axis');
    expect(labels).toEqual(
      expect.arrayContaining(['Length', 'Width', 'Depth', 'Corner R', 'Removed']),
    );
    expect(labels).not.toContain('Ø');
    expect(labels).not.toContain('Thread');
  });

  it('nothing to show for a highlight that is no feature of the graph, or no highlight', () => {
    expect(
      buildSelectedFeatureCard(
        { id: 'v2:unclaimed', occurrences: [{ face_ids: [99] }] },
        features,
        null,
        lines,
      ),
    ).toBeNull();
    expect(buildSelectedFeatureCard(null, features, null, lines)).toBeNull();
  });

  it('no cost when no priced line names the features', () => {
    expect(buildSelectedFeatureCard(tapped, features, null, [])?.cost).toBeNull();
  });
});

describe('shownPickedInstance', () => {
  const top = feat('pf', 'PlanarFace', 'default', [
    { face_ids: [88], area_mm2: 525.9 },
    { face_ids: [60], area_mm2: 1200 },
  ]);
  const all = [tapped, pocket, top];
  const everything = { id: 'op-all', occurrences: all.flatMap((f) => f.occurrences) };

  it('a face clicked while an operation row lights every feature: the card is the clicked instance, not nothing', () => {
    const picked = shownPickedInstance(
      { featureId: 'pf', occurrenceIndex: 0 },
      everything,
      all,
    );
    expect(picked?.occurrences.map((o) => o.face_ids)).toEqual([[88]]);
    expect(buildSelectedFeatureCard(picked, all, null, [])).toMatchObject({
      title: 'Planar face',
      count: 1,
      faceCount: 1,
    });
  });

  it('the clicked instance inside the group its tree row lights', () => {
    expect(
      shownPickedInstance({ featureId: 'pf', occurrenceIndex: 1 }, top, all)
        ?.occurrences[0]?.face_ids,
    ).toEqual([60]);
  });

  it('once something else is on show (a different selection), the old click no longer speaks for it', () => {
    expect(
      shownPickedInstance({ featureId: 'pf', occurrenceIndex: 0 }, tapped, all),
    ).toBeNull();
    expect(shownPickedInstance(null, everything, all)).toBeNull();
    expect(
      shownPickedInstance({ featureId: 'gone', occurrenceIndex: 0 }, everything, all),
    ).toBeNull();
  });
});

describe('buildFaceCard', () => {
  const faceGraph = {
    face_attributes: [
      {
        surface_type: 'cylinder',
        area_mm2: 31.324,
        centroid: [0, -9, 4.9715],
        reversed: true,
        axis: [0, 0, 1],
        radius_mm: 1.2645,
      },
      {
        surface_type: 'plane',
        area_mm2: 60.955,
        centroid: [0, -32, 0.0716],
        reversed: false,
        normal: [0, -1, 0],
      },
      {
        surface_type: 'BSplineSurface',
        area_mm2: 2.107,
        centroid: [1, 2, 3],
        reversed: false,
      },
    ],
    edge_graph: [],
  } as unknown as FaceGraph;

  it('an end face outside every feature: what the engine measured on it, and that no feature owns it', () => {
    const card = buildFaceCard(1, faceGraph);
    expect(card).toMatchObject({
      title: 'Flat face',
      subtitle: 'Face 1',
      count: 1,
      operations: [],
      cost: null,
    });
    expect(
      Object.fromEntries((card?.facts ?? []).map((f) => [f.label, f.value])),
    ).toEqual({ Area: '61.0 mm²', Faces: '−Y', Centre: '0.0, -32.0, 0.1 mm' });
    expect(card?.note).toMatch(/no extracted feature/);
  });

  it('a cylindrical face gives its diameter and axis; a freeform one just its area', () => {
    const facts = Object.fromEntries(
      (buildFaceCard(0, faceGraph)?.facts ?? []).map((f) => [f.label, f.value]),
    );
    expect(facts).toMatchObject({ Ø: '2.53 mm', Axis: '+Z' });
    expect(buildFaceCard(2, faceGraph)?.title).toBe('Freeform face');
  });

  it('nothing for a face the engine has no attributes for', () => {
    expect(buildFaceCard(9, faceGraph)).toBeNull();
    expect(buildFaceCard(0, null)).toBeNull();
  });
});

describe('buildFaceCard: round edges of a flat face', () => {
  const faceGraph = {
    face_attributes: Object.assign([], {
      2: {
        surface_type: 'cone',
        area_mm2: 6.69,
        centroid: [0, -31.8766, -0.7042],
        reversed: true,
        axis: [0, -1, 0],
        radius_mm: 3.625,
      },
      3: {
        surface_type: 'plane',
        area_mm2: 1.3,
        centroid: [0, -32, 5],
        reversed: false,
        normal: [0, 0, 1],
      },
      5: {
        surface_type: 'plane',
        area_mm2: 60.955,
        centroid: [0, -32, 0.0716],
        reversed: false,
        normal: [0, -1, 0],
      },
      16: {
        surface_type: 'cone',
        area_mm2: 13.051,
        centroid: [0, -31.8741, 0],
        reversed: false,
        axis: [0, 1, 0],
        radius_mm: 5.875,
      },
      30: {
        surface_type: 'cylinder',
        area_mm2: 4,
        centroid: [3, -31, 3],
        reversed: true,
        axis: [0, 1, 0],
        radius_mm: 1,
      },
    }),
    edge_graph: [
      { a: 5, b: 2, convexity: 'convex', dihedral_deg: 135 },
      { a: 16, b: 5, convexity: 'convex', dihedral_deg: 135 },
      { a: 5, b: 3, convexity: 'convex', dihedral_deg: 90 },
      { a: 5, b: 30, convexity: 'convex', dihedral_deg: 90 },
    ],
  } as unknown as FaceGraph;
  const chamfers = [
    feat('c75', 'Edge', 'chamfer', [{ face_ids: [2] }], { diameter_mm: 7.5 }),
    feat('c12', 'Edge', 'chamfer', [{ face_ids: [16] }], { diameter_mm: 12 }),
  ] as FeatureNodeV2[];

  it('the outer diameter with its radius, and every circular edge, from the features and cylinders it meets', () => {
    const facts = Object.fromEntries(
      (buildFaceCard(5, faceGraph, chamfers)?.facts ?? []).map((f) => [f.label, f.value]),
    );
    expect(facts['Outer Ø']).toBe('12.00 mm (R 6.00)');
    expect(facts['Round edges']).toBe('Ø12.00 chamfer, Ø7.50 chamfer, Ø2.00 edge');
  });

  it('no round edges for a face that meets none', () => {
    const labels = (buildFaceCard(3, faceGraph, chamfers)?.facts ?? []).map(
      (f) => f.label,
    );
    expect(labels).not.toContain('Outer Ø');
    expect(labels).not.toContain('Round edges');
  });
});

describe("a hole's diameter on the card", () => {
  const group = (diameters: (number | undefined)[]) =>
    feat(
      'h',
      'SimpleHole',
      'blind',
      diameters.map((d, i) => ({
        face_ids: [50 + 2 * i, 51 + 2 * i],
        depth_mm: 7.008,
        ...(d === undefined ? {} : { diameter_mm: d }),
      })),
      { diameter_mm: 3.2, canonical_operation: 'Drilling // SimpleHole' },
    );
  const diameter = (f: FeatureNodeV2) =>
    buildSelectedFeatureCard(f, [f], null, [])?.facts.find((x) => x.label === 'Ø')?.value;

  it('is the one measured on the hole, not the size of its group', () => {
    expect(diameter(group([3.162, 3.162]))).toBe('3.16 mm');
  });

  it('is a range when the holes of one group measure differently', () => {
    expect(diameter(group([3.162, 3.24]))).toBe('3.16 – 3.24 mm');
  });

  it("is the group's size on an analysis that kept no measurement on the hole", () => {
    expect(diameter(group([undefined, undefined]))).toBe('3.20 mm');
  });
});
