import { describe, expect, it } from 'vitest';

import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import { buildProcessTree, type ProcessTreeNode } from '@/lib/features/process-tree';
import type { FeatureGraph, FeatureGraphSummary } from '@/lib/types/manufacturing';

const item = {
  id: 'i1',
  name: 'Hub',
  partNumber: 'P-1',
  material: 'Aluminium',
  materialGrade: '6061',
  quantity: 1,
} as unknown as BOMItem;
const summary = {} as FeatureGraphSummary;
const fg = {
  classification: { family: 'turned' },
  feature_graph_v2: { features: [] },
} as unknown as FeatureGraph;
const line = (o: Record<string, unknown>) => ({
  cycleTimeMin: 0.1,
  machineName: 'Lathe A',
  processGroup: 'Machining',
  machineClass: '3_axis_lathe',
  ...o,
});
const lines = [
  line({ process: 'Rough Turning' }),
  line({
    process: 'Drilling',
    setups: {
      count: 2,
      basis: 'Reached from both ends of the part: one chucking for each end',
    },
  }),
  line({
    process: 'Tapping',
    machineClass: 'tapping',
    hostMachineClass: '3_axis_lathe',
    setups: { count: 1, basis: 'Reached from one end of the part: one chucking' },
  }),
  line({ process: 'Secondary Setup (Rechuck)', actsOnWholePart: true }),
  line({ process: 'Deburring', machineClass: 'manual_deburr', machineName: 'Bench' }),
];
const cost = (over: Record<string, unknown> = {}) =>
  ({
    processLines: lines,
    setupCount: 2,
    setupsByMachine: [{ machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 2 }],
    ...over,
  }) as unknown as CostSummaryDto;
const steps = (tree: ProcessTreeNode) =>
  (tree.children ?? []).flatMap((g) =>
    g.kind === 'operation' ? [g] : (g.children ?? []),
  );
const byLabel = (tree: ProcessTreeNode, label: string) =>
  steps(tree).find((s) => s.label === label);

describe('buildProcessTree: how many times the part is held', () => {
  it("the route's setups stand beside the part", () => {
    const tree = buildProcessTree(item, fg, summary, 'USA', undefined, cost());
    expect(tree).toMatchObject({ kind: 'part', setups: '2 setups' });
    const pair = buildProcessTree(
      item,
      fg,
      summary,
      'USA',
      undefined,
      cost({
        setupCount: 4,
        setupsByMachine: [
          { machineClass: '3_axis_lathe', label: '3 Axis Lathe', setups: 3 },
          { machineClass: '5_axis_mill', label: '5 Axis Mill', setups: 1 },
        ],
      }),
    );
    expect(pair.setups).toBe('4 setups: 3 Axis Lathe 3 + 5 Axis Mill 1');
  });

  it('a step shows its own setups where the engine states them, with the reason in its details', () => {
    const tree = buildProcessTree(item, fg, summary, 'USA', undefined, cost());
    const drilling = byLabel(tree, 'Drilling');
    expect(drilling).toMatchObject({
      setups: '2 setups',
      setupsWhy: 'Reached from both ends of the part: one chucking for each end',
    });
    expect(drilling?.attrs).toEqual(
      expect.arrayContaining([
        { name: 'Setups', value: '2 setups' },
        {
          name: 'Why',
          value: 'Reached from both ends of the part: one chucking for each end',
        },
      ]),
    );
    expect(byLabel(tree, 'Tapping')?.setups).toBe('1 setup');
  });

  it("a step with no count of its own is shown within its machine's setups; the setup step itself and another station show none", () => {
    const tree = buildProcessTree(item, fg, summary, 'USA', undefined, cost());
    expect(byLabel(tree, 'Rough Turning')?.setups).toBe('up to 2 setups');
    expect(byLabel(tree, 'Secondary Setup (Rechuck)')?.setups).toBeUndefined();
    expect(byLabel(tree, 'Deburring')?.setups).toBeUndefined();
  });

  it('a route with no setups on file shows none anywhere', () => {
    const tree = buildProcessTree(
      item,
      fg,
      summary,
      'USA',
      undefined,
      cost({
        setupCount: undefined,
        setupsByMachine: undefined,
        processLines: [line({ process: 'Rough Turning' })],
      }),
    );
    expect(tree.setups).toBeUndefined();
    expect(byLabel(tree, 'Rough Turning')?.setups).toBeUndefined();
  });
});

describe('buildProcessTree: the features of a CAM-timed step', () => {
  const camTime = {
    source: 'generated',
    programs: ['live-tool-1.nc'],
    machineName: 'Lathe A',
    operations: [],
    calculatorMin: null,
    unreachedPct: 0,
  };
  const slots = {
    name: 'Slot Milling // Slot ×2',
    timeSec: 4,
    featureType: 'Slot',
    count: 2,
    featureIds: ['Slot-radial_c9'],
    faceIds: [4, 5, 6, 7],
  };
  const graph = {
    classification: { family: 'turned' },
    feature_graph_v2: {
      features: [
        {
          id: 'Slot-radial_c9',
          feature_type: 'Slot',
          variant: 'radial',
          occurrences: [{}, {}, {}],
        },
      ],
    },
  } as unknown as FeatureGraph;
  const rows = (over: Record<string, unknown>) => {
    const tree = buildProcessTree(
      item,
      graph,
      summary,
      'USA',
      undefined,
      cost({
        processLines: [
          line({ process: 'Bulk Milling', featureBreakdown: [slots], ...over }),
        ],
      }),
    );
    return byLabel(tree, 'Bulk Milling')?.children ?? [];
  };

  it('lists the slots it mills, lighting their own faces, with no calculator time', () => {
    expect(rows({ camTime })).toMatchObject([
      { label: 'Slot Milling // Slot ×2', faceOccurrences: [[4, 5, 6, 7]], attrs: [] },
    ]);
  });

  it("a step its calculators time states each row's time", () => {
    expect(rows({})).toMatchObject([
      {
        label: 'Slot Milling // Slot ×2',
        faceOccurrences: [[4, 5, 6, 7]],
        attrs: [{ name: 'Time', value: '4 sec' }],
      },
    ]);
  });
});
