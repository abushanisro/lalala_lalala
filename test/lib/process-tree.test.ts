import { describe, expect, it } from 'vitest';

import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import {
  buildProcessTree,
  collectLeaves,
  findNode,
  type ProcessTreeNode,
} from '@/lib/features/process-tree';
import { treePathForOccurrence } from '@/lib/features/tree-feature-path';
import type { FeatureGraph, FeatureGraphSummary } from '@/lib/types/manufacturing';

const item = {
  id: 'i1',
  name: 'Bracket',
  partNumber: 'P-1',
  material: 'Steel',
  materialGrade: 'CRCA',
  quantity: 1,
} as unknown as BOMItem;
const summary = {} as FeatureGraphSummary;
const stored = [
  { opNbr: 20, category: 'Deburring', machineName: 'Deburr 1', machineClass: 'deburr' },
  { opNbr: 10, category: 'Laser Cutting', machineName: 'Trumpf 3030' },
  { opNbr: 30, category: 'Removed step', isActive: false },
];
const recommended = {
  processRecommendations: [{ process: 'Turret Punching', estimated_time_sec: 42 }],
} as unknown as FeatureGraph;
const costed = {
  processLines: [
    { process: 'Injection Molding', cycleTimeMin: 0.5, machineName: 'Arburg' },
  ],
} as unknown as CostSummaryDto;

const operations = (tree: ProcessTreeNode) =>
  (tree.children ?? [])
    .flatMap((g) => g.children ?? [])
    .map((o) => `${o.label} @ ${o.machine}`);

describe('buildProcessTree: which process list the tree shows', () => {
  it('shows only the part when nothing is applied, saved, recommended or costed', () => {
    expect(buildProcessTree(item, null, summary, 'Plant A')).toEqual({
      id: 'root',
      kind: 'part',
      label: 'Bracket',
      factory: 'Plant A',
      children: [],
    });
  });

  it('shows the chosen route first, in the order given', () => {
    expect(
      operations(
        buildProcessTree(
          item,
          recommended,
          summary,
          'Plant A',
          ['Laser Cutting', 'Bending'],
          costed,
          null,
          stored,
        ),
      ),
    ).toEqual(['Laser Cutting @ Trumpf 3030', 'Bending @ Not set']);
  });

  it('shows the saved process rows, in operation order and without inactive rows, ahead of the recommendation and the costed lines', () => {
    expect(
      operations(
        buildProcessTree(
          item,
          recommended,
          summary,
          'Plant A',
          undefined,
          costed,
          null,
          stored,
        ),
      ),
    ).toEqual(['Laser Cutting @ Trumpf 3030', 'Deburring @ Deburr 1']);
  });

  it('shows the analysis recommendation when nothing is chosen or saved', () => {
    expect(
      operations(
        buildProcessTree(item, recommended, summary, 'Plant A', undefined, costed),
      ),
    ).toEqual(['Turret Punching @ Not set']);
  });

  it('falls back to the costed lines, with the machine each was costed on', () => {
    expect(
      operations(buildProcessTree(item, null, summary, 'Plant A', undefined, costed)),
    ).toEqual(['Injection Molding @ Arburg']);
  });

  it('puts every operation under one process group and gives an operation without features a single placeholder row', () => {
    const tree = buildProcessTree(item, null, summary, 'Plant A', [
      'Laser Cutting',
      'Bending',
    ]);
    expect(tree.children?.map((g) => `${g.kind} ${g.id} ${g.label}`)).toEqual([
      'group grp_0 Unclassified',
    ]);
    expect(collectLeaves(tree).map((l) => `${l.kind} ${l.id} ${l.label}`)).toEqual([
      'feature nodata_0 No feature data',
      'feature nodata_1 No feature data',
    ]);
  });
});

describe('findNode', () => {
  const tree = buildProcessTree(item, null, summary, 'Plant A', [
    'Laser Cutting',
    'Bending',
  ]);

  it('finds a node at any depth by its id', () => {
    expect(findNode(tree, 'op_1')?.label).toBe('Bending');
    expect(findNode(tree, 'nodata_0')?.kind).toBe('feature');
  });

  it('returns null for an id that is not in the tree', () => {
    expect(findNode(tree, 'missing')).toBeNull();
  });
});

describe('buildProcessTree: a forged part', () => {
  const forgedItem = { ...item, familyClassification: 'forged' } as unknown as BOMItem;
  const fg = {
    classification: { family: 'forged' },
    feature_graph_v2: {
      features: [
        {
          id: 'planarface',
          feature_type: 'PlanarFace',
          variant: 'default',
          occurrences: [{ face_ids: [0] }, { face_ids: [1] }],
        },
        {
          id: 'h1',
          feature_type: 'SimpleHole',
          variant: 'through',
          occurrences: [{ face_ids: [2], diameter_mm: 6 }],
        },
      ],
    },
  } as unknown as FeatureGraph;
  const lines = {
    processLines: [
      {
        process: 'Band Saw',
        machineName: 'DoAll',
        cycleTimeMin: 0.17,
        actsOnWholePart: true,
        featureBreakdown: [{ name: 'Band Saw', timeSec: 10.46, count: 1 }],
      },
      {
        process: 'Hammer',
        machineName: 'Lasco HO 125',
        cycleTimeMin: 0.18,
        formsPartFeatures: true,
      },
    ],
  } as unknown as CostSummaryDto;
  const tree = buildProcessTree(
    forgedItem,
    fg,
    summary,
    'USA',
    ['Band Saw', 'Hammer'],
    lines,
  );
  const steps = (tree.children ?? []).flatMap((g) => g.children ?? []);
  const rows = (process: string) =>
    (steps.find((s) => s.label === process)?.children ?? []).map((c) => c.label);

  it('the forming step lists every feature, grouped by type, each highlighting its faces', () => {
    expect(rows('Hammer')).toEqual(['PlanarFace ×2', 'SimpleHole ×1']);
  });

  it('a type row opens into one row per feature, each highlighting only its own faces', () => {
    const hammer = steps.find((s) => s.label === 'Hammer')!;
    const planar = hammer.children!.find((c) => c.label === 'PlanarFace ×2')!;
    expect(planar.children!.map((c) => c.label)).toEqual([
      'PlanarFace 1',
      'PlanarFace 2',
    ]);
    expect(planar.children![1]!.v2Occurrences).toEqual([
      { featureId: 'planarface', occurrenceIndex: 1 },
    ]);
  });

  it('a face picked on the 3D model selects the row of its own feature', () => {
    const path = treePathForOccurrence(tree, 'planarface', 1)!;
    expect(findNode(tree, path.at(-1)!)!.label).toBe('PlanarFace 2');
  });

  it('a step on the whole part shows the part, highlighted whole; never its time as text', () => {
    expect(rows('Band Saw')).toEqual(['Whole part']);
    expect(JSON.stringify(tree)).not.toMatch(/10\.46/);
  });
});

describe('buildProcessTree: steps that share a name', () => {
  const assembly = {
    id: 'a1',
    name: 'liner',
    itemType: 'assembly',
    quantity: 1,
  } as unknown as BOMItem;
  const line = (process: string, names: string[]) => ({
    process,
    cycleTimeMin: 0.1,
    machineName: `${process} station`,
    featureBreakdown: names.map((name) => ({
      name,
      featureType: 'AssemblyComponent',
      timeSec: 1,
      count: 1,
    })),
  });
  const cost = {
    processLines: [
      line('Pick and Place', ['Housing x 1', 'Bracket x 2']),
      line('Pick and Place', ['The finished assembly unloaded']),
      line('Mechanical Assembly', ['Housing: 5 x M4 screwed']),
      line('Mechanical Assembly', ['Housing: 3 x M3 screwed']),
    ],
  } as unknown as CostSummaryDto;
  const stepsOf = (tree: ProcessTreeNode) =>
    (tree.children ?? [])
      .flatMap((g) => g.children ?? [])
      .map((o) => `${o.label}: ${(o.children ?? []).map((f) => f.label).join(', ')}`);
  const expected = [
    'Pick and Place: Housing x 1, Bracket x 2, The finished assembly unloaded',
    'Mechanical Assembly: Housing: 5 x M4 screwed, Housing: 3 x M3 screwed',
  ];

  it("each costed line's features are listed once, under one step per process and machine", () => {
    expect(
      stepsOf(buildProcessTree(assembly, null, summary, 'USA', undefined, cost)),
    ).toEqual(expected);
  });

  it('the part handled whole by two lines (loaded, then unloaded) is listed once', () => {
    const whole = {
      processLines: [
        { ...line('Pick and Place', ['Part ×1']), actsOnWholePart: true },
        { ...line('Pick and Place', ['Finished assembly ×1']), actsOnWholePart: true },
      ],
    } as unknown as CostSummaryDto;
    expect(
      stepsOf(buildProcessTree(assembly, null, summary, 'USA', undefined, whole)),
    ).toEqual(['Pick and Place: Whole part']);
  });

  it('steps of one process on different machines stay apart', () => {
    const two = {
      processLines: [
        line('Pick and Place', ['A x 1']),
        { ...line('Pick and Place', ['B x 1']), machineName: 'Robot cell' },
      ],
    } as unknown as CostSummaryDto;
    expect(
      stepsOf(buildProcessTree(assembly, null, summary, 'USA', undefined, two)),
    ).toEqual(['Pick and Place: A x 1', 'Pick and Place: B x 1']);
  });

  it('the applied rows pair with the lines of their name in operation order', () => {
    const applied = [
      'Pick and Place',
      'Pick and Place',
      'Mechanical Assembly',
      'Mechanical Assembly',
    ].map((category, i) => ({ opNbr: (i + 1) * 10, category }));
    expect(
      stepsOf(
        buildProcessTree(assembly, null, summary, 'USA', undefined, cost, null, applied),
      ),
    ).toEqual(expected);
  });
});

describe('buildProcessTree: an unpriced molding step keeps its recognised features', () => {
  const molded = {
    classification: { family: 'plastic_molded' },
  } as unknown as FeatureGraph;
  const gapLine = {
    process: 'Multi-Shot Molding',
    cycleTimeMin: 0,
    machineName: null,
    processGroup: 'Assembly Plastic Molding',
    physicsGap: { gapType: 'not_costed', reason: 'A multi-shot part needs two shots.' },
    catalogOperations: [
      {
        operations: ['Mold Hole'],
        featureType: 'SimpleHole',
        variant: 'default',
        diameterMm: 2.5,
        count: 7,
        featureIds: ['h1'],
        status: 'resolved',
        children: [],
      },
    ],
  };
  const cost = {
    processLines: [
      { process: 'Gate Trimming', cycleTimeMin: 0.1, machineName: 'Bench' },
      gapLine,
    ],
  } as unknown as CostSummaryDto;

  it('lists the operations under the unresolved step behind saved rows of another route', () => {
    const tree = buildProcessTree(item, molded, summary, 'USA', undefined, cost, null, [
      { opNbr: 10, category: 'Hammer', machineName: 'Lasco' },
    ]);
    const gap = findNode(tree, 'op_gap_Multi-Shot Molding');
    expect(gap?.label).toBe('Multi-Shot Molding · unresolved');
    expect(gap?.children?.length).toBeGreaterThan(0);
    expect(JSON.stringify(gap)).toContain('Mold Hole');
  });

  it('shows the quoted steps, with their features, when no saved rows are given (a stale route is not passed)', () => {
    const tree = buildProcessTree(
      item,
      molded,
      summary,
      'USA',
      undefined,
      cost,
      null,
      null,
    );
    expect(operations(tree)).toEqual(['Gate Trimming @ Bench', 'Multi-Shot Molding @ Not set']);
    expect(JSON.stringify(findNode(tree, 'op_1'))).toContain('Mold Hole');
  });
});

describe('buildProcessTree: a molded part shows its costed steps and their features, nothing else', () => {
  const molded = {
    classification: { family: 'plastic_molded' },
  } as unknown as FeatureGraph;
  const moldedItem = { ...item, name: 'Cover', volume: 18_800 } as unknown as BOMItem;
  const moldedSummary = {
    wallThicknessNominalMm: 1.5,
    undraftedFaceCount: 12,
  } as unknown as FeatureGraphSummary;
  const hole = (ids: string[], reason: string) => ({
    operations: ['Mold Hole'],
    featureType: 'SimpleHole',
    variant: 'through',
    diameterMm: 3.2,
    count: ids.length,
    featureIds: ids,
    status: 'resolved',
    children: [],
    reason,
  });
  const cost = {
    processLines: [
      {
        process: 'Injection Molding',
        cycleTimeMin: 0.3,
        machineName: 'Kawaguchi KM140',
        processGroup: 'Plastic Molding',
        catalogOperations: [
          hole(['h1'], 'By a lifter.'),
          hole(['h2', 'h3'], 'By the mold halves.'),
          {
            operations: ['Mold'],
            featureType: 'PlanarFace',
            variant: '',
            diameterMm: null,
            count: 50,
            featureIds: ['pf'],
            status: 'resolved',
            children: [],
          },
        ],
      },
      {
        process: 'Gate Trimming',
        cycleTimeMin: 0.01,
        machineName: 'Gate trimming (operator)',
        processGroup: 'Plastic Molding',
      },
      {
        process: 'Weight Check',
        cycleTimeMin: 0.001,
        machineName: 'Bench scale (reference)',
        processGroup: 'Plastic Molding',
        featureBreakdown: [
          { name: 'Weight Check: 0.01 s', timeSec: 0.01, featureType: 'x', count: 1 },
        ],
      },
    ],
  } as unknown as CostSummaryDto;
  const tree = buildProcessTree(
    moldedItem,
    molded,
    moldedSummary,
    'USA',
    undefined,
    cost,
    1.04,
  );

  it('the steps sit directly under the part (the panel header names the one process group)', () => {
    expect(tree.children?.map((n) => `${n.kind} ${n.label}`)).toEqual([
      'operation Injection Molding',
      'operation Gate Trimming',
      'operation Weight Check',
    ]);
  });

  it('a step with nothing to list is a row of its own: no "No feature data", no cost-line text', () => {
    expect(findNode(tree, 'op_1')?.children).toEqual([]);
    expect(findNode(tree, 'op_2')?.children).toEqual([]);
  });

  it("the molding step lists each kind of feature once, then the undrafted faces; the part's molded figures are the step's own", () => {
    const molding = findNode(tree, 'op_0')!;
    expect(molding.children?.map((c) => c.label)).toEqual([
      'SimpleHole Ø3.2 ×3',
      'Surfaces and edges ×50',
      'Undrafted Faces (12)',
    ]);
    expect(molding.attrs).toEqual(
      expect.arrayContaining([
        { name: 'Volume', value: '18,800 mm³' },
        { name: 'Wall nom.', value: '1.5 mm' },
      ]),
    );
  });

  it('a part in two process groups keeps its groups', () => {
    const two = {
      processLines: [
        ...cost.processLines,
        {
          process: 'Pad Printing',
          cycleTimeMin: 0.1,
          machineName: 'Pad printer',
          processGroup: 'Decoration',
        },
      ],
    } as unknown as CostSummaryDto;
    expect(
      buildProcessTree(
        moldedItem,
        molded,
        moldedSummary,
        'USA',
        undefined,
        two,
        1.04,
      ).children?.map((n) => n.kind),
    ).toEqual(['group', 'group']);
  });
});
