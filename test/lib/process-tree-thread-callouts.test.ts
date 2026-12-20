import { describe, expect, it } from 'vitest';

import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import {
  buildProcessTree,
  findNode,
  type ProcessTreeNode,
} from '@/lib/features/process-tree';
import type { FeatureGraph, FeatureGraphSummary } from '@/lib/types/manufacturing';

const item = {
  id: 'i1',
  name: 'Bracket',
  partNumber: 'P-1',
  material: 'Aluminium',
  materialGrade: '6061',
  quantity: 1,
  drawingIntelligence: {
    threads: [
      { size: 'M2.5', pitch: 0.45, count: 1 },
      { size: 'M10', pitch: 1.5, count: 1 },
      { size: 'M6', pitch: 1, count: 1 },
    ],
  },
} as unknown as BOMItem;
const summary = {} as FeatureGraphSummary;
const SMALL = 'SimpleHole-threaded_d2.0_c2';
const LARGE = 'SimpleHole-threaded_d8.5_c1';
const fg = {
  classification: { family: 'milled' },
  feature_graph_v2: {
    features: [
      {
        id: SMALL,
        feature_type: 'SimpleHole',
        variant: 'threaded',
        diameter_mm: 2,
        occurrences: [
          { centroid: [0, 0, 0], face_ids: [1], tapped: true, spec: 'M2.5×0.45' },
          { centroid: [9, 0, 0], face_ids: [2], tapped: true, spec: 'M2.5×0.45' },
        ],
      },
      {
        id: LARGE,
        feature_type: 'SimpleHole',
        variant: 'threaded',
        diameter_mm: 8.5,
        occurrences: [
          { centroid: [0, 9, 0], face_ids: [3], tapped: true, spec: 'M10×1.5' },
        ],
      },
    ],
  },
} as unknown as FeatureGraph;
const line = (o: Record<string, unknown>) => ({
  cycleTimeMin: 0.1,
  machineName: 'Mill A',
  processGroup: 'Machining',
  ...o,
});
const mill = line({
  process: '5 Axis Mill',
  machineClass: '5_axis_mill',
  featureBreakdown: [
    { name: 'Bulk Milling', timeSec: 141, count: 1 },
    { name: 'Chamfering Ø2.0mm ×2', timeSec: 2, count: 2, featureIds: [SMALL] },
  ],
});
const drilling = line({
  process: 'Drilling',
  machineClass: '5_axis_mill',
  featureBreakdown: [
    { name: 'Drilling Ø2.0mm ×2', timeSec: 2, count: 2, featureIds: [SMALL] },
    { name: 'Drilling Ø8.5mm', timeSec: 3, count: 1, featureIds: [LARGE] },
  ],
});
const tapping = line({
  process: 'Tapping',
  machineClass: 'tapping',
  featureBreakdown: [
    {
      name: 'M2.5 tapped ×2',
      timeSec: 2,
      count: 2,
      featureIds: [SMALL],
      occurrenceRefs: [
        { featureId: SMALL, occurrenceIndex: 0 },
        { featureId: SMALL, occurrenceIndex: 1 },
      ],
    },
    {
      name: 'M10 tapped ×1',
      timeSec: 4,
      count: 1,
      featureIds: [LARGE],
      occurrenceRefs: [{ featureId: LARGE, occurrenceIndex: 0 }],
    },
  ],
});
const cost = (lines: unknown[]) => ({ processLines: lines }) as unknown as CostSummaryDto;

const node = (tree: ProcessTreeNode, id: string): ProcessTreeNode => {
  const found = findNode(tree, id);
  if (!found) throw new Error(`the tree has no node ${id}`);
  return found;
};
const operations = (tree: ProcessTreeNode) =>
  (tree.children ?? []).flatMap((g) => g.children ?? []);

describe('buildProcessTree: the threads called out on the drawing', () => {
  it('are rows of the Tapping step, whose label counts the instances it taps, and not a step of their own', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling, tapping]),
    );
    expect(operations(tree).map((o) => o.label)).toEqual([
      '5 Axis Mill',
      'Drilling',
      'Tapping [2]',
    ]);
    expect(findNode(tree, 'op_threads')).toBeNull();
    expect(operations(tree).at(2)?.children?.at(-1)).toMatchObject({
      id: 'thread_features',
      label: 'Drawing thread callouts',
      machine: 'Mill A',
    });
  });

  it("each lights the model's own tapped holes of its thread, and says how many there are", () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling, tapping]),
    );
    const m25 = node(tree, 'thread_di_0');
    expect(m25).toMatchObject({ label: 'M2.5 ×1', machine: 'Mill A' });
    expect(m25.v2Occurrences).toEqual([
      { featureId: SMALL, occurrenceIndex: 0 },
      { featureId: SMALL, occurrenceIndex: 1 },
    ]);
    expect(m25.attrs).toContainEqual({
      name: 'In the 3D model',
      value: '2 tapped holes',
    });
    const m10 = node(tree, 'thread_di_1');
    expect(m10.v2Occurrences).toEqual([{ featureId: LARGE, occurrenceIndex: 0 }]);
    expect(m10.attrs).toContainEqual({ name: 'In the 3D model', value: '1 tapped hole' });
    expect(node(tree, 'thread_features').v2Occurrences).toHaveLength(3);
  });

  it('a thread the model has no hole for lights nothing and says nothing is costed for it', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling, tapping]),
    );
    const m6 = node(tree, 'thread_di_2');
    expect(m6.v2Occurrences).toBeUndefined();
    expect(m6.attrs).toContainEqual({
      name: 'In the 3D model',
      value: 'No tapped hole of this thread in the 3D model: nothing is costed for it',
    });
  });

  it('with no Tapping step they are a step of their own with no machine, and still light their holes', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling]),
    );
    expect(node(tree, 'op_threads')).toMatchObject({
      label: 'Threaded Features',
      machine: 'Not set',
    });
    expect(node(tree, 'thread_di_0').v2Occurrences).toHaveLength(2);
  });

  it('the Drilling step lists the holes it drills, each row with its features: it is not "No feature data"', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling, tapping]),
    );
    const drill = operations(tree).at(1);
    expect(drill?.children?.map((c) => c.label)).not.toContain('No feature data');
    expect(drill?.children?.map((c) => c.v2FeatureIds)).toEqual([[SMALL], [LARGE]]);
  });

  it('an operation tied to no feature (milling away the stock around the part) lights the whole part, and its row says so', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'India',
      undefined,
      cost([mill, drilling, tapping]),
    );
    const [bulk, chamfer] = operations(tree).at(0)?.children ?? [];
    expect(bulk).toMatchObject({ label: 'Bulk Milling', wholePart: true });
    expect(bulk?.attrs).toContainEqual({
      name: 'Acts on',
      value: 'The whole part: this operation is tied to no single feature',
    });
    expect(chamfer).toMatchObject({ v2FeatureIds: [SMALL] });
    expect(chamfer?.wholePart).toBeUndefined();
  });

  it('a row beside rows that name their instances still lights its own features', () => {
    const mixed = line({
      process: 'Tapping',
      machineClass: 'tapping',
      featureBreakdown: [
        {
          name: 'M2.5 tapped ×2',
          timeSec: 2,
          count: 2,
          featureIds: [SMALL],
          occurrenceRefs: [{ featureId: SMALL, occurrenceIndex: 0 }],
        },
        { name: 'M10 tapped ×1', timeSec: 4, count: 1, featureIds: [LARGE] },
        { name: 'Tool change', timeSec: 5, count: 1 },
      ],
    });
    const rows =
      operations(
        buildProcessTree(
          item,
          fg,
          summary,
          'India',
          undefined,
          cost([mill, drilling, mixed]),
        ),
      ).at(2)?.children ?? [];
    expect(rows[0]?.v2Occurrences).toEqual([{ featureId: SMALL, occurrenceIndex: 0 }]);
    expect(rows[1]?.v2FeatureIds).toEqual([LARGE]);
    expect(rows[2]).toMatchObject({ label: 'Tool change', wholePart: true });
  });
});
