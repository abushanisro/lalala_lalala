import { describe, expect, it } from 'vitest';

import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';
import { computeFeatureNodeVisual } from '@/lib/features/operation-highlight';
import { buildProcessTree, type ProcessTreeNode } from '@/lib/features/process-tree';
import { makesNoFeature } from '@/lib/features/process-tree-family';
import type { FeatureGraph, FeatureGraphSummary } from '@/lib/types/manufacturing';

const item = {
  id: 'i1',
  name: 'Housing',
  partNumber: 'P-1',
  material: 'Aluminium',
  materialGrade: '6061',
  quantity: 1,
} as unknown as BOMItem;
const summary = {} as FeatureGraphSummary;
const occ = (...faces: number[]) => ({ centroid: [0, 0, 0], face_ids: faces });
const planar = {
  id: 'PlanarFace-default',
  feature_type: 'PlanarFace',
  variant: 'default',
  occurrences: [occ(1), occ(2), occ(3)],
};
const pocket = {
  id: 'PocketV2-default',
  feature_type: 'PocketV2',
  variant: 'default',
  occurrences: [occ(10, 11)],
};
const slot = {
  id: 'Slot-dovetail',
  feature_type: 'Slot',
  variant: 'dovetail',
  occurrences: [occ(20, 21), occ(22)],
};
const fg = {
  classification: { family: 'milled' },
  feature_graph_v2: { features: [planar, pocket, slot] },
} as unknown as FeatureGraph;
const MILL = 'Virtual 5 Axis Mill - Large';
const line = (process: string, o: Record<string, unknown> = {}) => ({
  process,
  processGroup: 'Machining',
  cycleTimeMin: 1,
  machineName: MILL,
  hostMachineClass: 'five_axis_mill',
  ...o,
});
const group = (
  operation: string,
  featureType: string,
  feature: { id: string },
  indexes: number[],
  reason = 'The NC programs state the faces this operation cuts.',
) => ({
  operation,
  featureType,
  reason,
  instances: indexes.map((i) => ({
    label: `${featureType}:${i + 1}`,
    featureId: feature.id,
    occurrenceIndex: i,
  })),
});
const lines = [
  line('Part Setup'),
  line('Rough Milling', {
    featureOperations: [
      group(
        'Rough Milling',
        'PlanarFace',
        planar,
        [0, 1, 2],
        'The reference catalog gives 5 Axis Mill the operation Rough Milling for PlanarFace.',
      ),
      group('Rough Milling', 'PocketV2', pocket, [0]),
    ],
  }),
  line('Finish Dovetail Milling', {
    featureOperations: [group('Finish Dovetail Milling', 'Slot', slot, [0, 1])],
    featureBreakdown: [
      {
        name: '3 faces',
        timeSec: 30,
        featureType: 'cam_operation',
        count: 3,
        faceIds: [20, 21, 22],
      },
      {
        name: 'inside corners left for EDM',
        timeSec: 12,
        featureType: 'cam_estimate',
        count: 1,
        faceIds: [21],
      },
    ],
  }),
  line('Corner Picking'),
];
const cost = { processLines: lines } as unknown as CostSummaryDto;
const tree = buildProcessTree(
  item,
  fg,
  summary,
  'India',
  lines.map((l) => l.process),
  cost,
);
const stepOf = (name: string): ProcessTreeNode => {
  const all = (tree.children ?? []).flatMap((g) => g.children ?? []);
  const found = all.find((o) => o.label === name || o.label.startsWith(`${name} [`));
  if (!found) throw new Error(`no step ${name} in ${all.map((o) => o.label).join(', ')}`);
  return found;
};
const rows = (name: string) => (stepOf(name).children ?? []).map((c) => c.label);

describe('buildProcessTree: each catalog operation lists the features it makes', () => {
  it("lists an operation's features by type, with how many, and each instance under its type", () => {
    expect(rows('Rough Milling')).toEqual(['PlanarFace ×3', 'PocketV2 ×1']);
    const planarRow = stepOf('Rough Milling').children?.[0];
    expect(planarRow?.children?.map((c) => c.label)).toEqual([
      'PlanarFace:1',
      'PlanarFace:2',
      'PlanarFace:3',
    ]);
    expect(planarRow?.attrs).toEqual([
      { name: 'Operation', value: 'Rough Milling' },
      {
        name: 'Why',
        value:
          'The reference catalog gives 5 Axis Mill the operation Rough Milling for PlanarFace.',
      },
    ]);
  });

  it('lights exactly the instances a row names, and one instance for an instance row', () => {
    const slotRow = stepOf('Finish Dovetail Milling').children?.[0];
    expect(slotRow?.label).toBe('Slot ×2');
    if (!slotRow) throw new Error('no Slot row');
    expect(
      computeFeatureNodeVisual(
        slotRow,
        [planar, pocket, slot] as never,
        [],
      )?.highlight.occurrences.map((o) => o.face_ids),
    ).toEqual([[20, 21], [22]]);
    const second = slotRow.children?.[1];
    if (!second) throw new Error('no second instance');
    expect(
      computeFeatureNodeVisual(
        second,
        [planar, pocket, slot] as never,
        [],
      )?.highlight.occurrences.map((o) => o.face_ids),
    ).toEqual([[22]]);
  });

  it('shows the features in place of the bare face count, and keeps what the CAM generation estimated beside them', () => {
    expect(rows('Finish Dovetail Milling')).toEqual([
      'Slot ×2',
      'inside corners left for EDM',
    ]);
    expect(rows('Finish Dovetail Milling')).not.toContain('3 faces');
  });

  it("never lists the part's features under Part Setup: clamping the part makes none of them", () => {
    expect(rows('Part Setup')).not.toContain('PlanarFace ×3');
    expect(rows('Part Setup').some((r) => /×\d+$/.test(r))).toBe(false);
    expect(makesNoFeature({ process: 'Part Setup' }, undefined)).toBe(true);
    expect(makesNoFeature({ process: 'Rough Milling' }, undefined)).toBe(false);
    expect(
      makesNoFeature({ process: 'Band Saw' }, { processGroup: 'Stock Machining' }),
    ).toBe(true);
  });

  it('lists a feature under its operations only: none is repeated as a lump under another step', () => {
    const everywhere = (tree.children ?? [])
      .flatMap((g) => g.children ?? [])
      .flatMap((o) => (o.children ?? []).map((c) => `${o.label} > ${c.label}`));
    expect(everywhere.filter((r) => r.endsWith('PlanarFace ×3'))).toEqual([
      'Rough Milling > PlanarFace ×3',
    ]);
    expect(everywhere.filter((r) => r.includes('Slot'))).toEqual([
      'Finish Dovetail Milling > Slot ×2',
    ]);
  });

  it("says a feature no operation lists, once, under the first step that cuts: not among that step's own, and never under Part Setup", () => {
    const unlisted = {
      id: 'Keyway-default',
      feature_type: 'Keyway',
      variant: 'default',
      occurrences: [occ(30), occ(31)],
    };
    const graph = {
      classification: { family: 'milled' },
      feature_graph_v2: { features: [planar, pocket, slot, unlisted] },
    } as unknown as FeatureGraph;
    const t = buildProcessTree(
      item,
      graph,
      summary,
      'India',
      lines.map((l) => l.process),
      cost,
    );
    const steps = (t.children ?? []).flatMap((g) => g.children ?? []);
    const holders = steps.filter((o) =>
      (o.children ?? []).some((c) => c.label.startsWith('Listed by no operation')),
    );
    expect(holders.map((o) => o.label)).toEqual(['Rough Milling']);
    const row = holders[0]?.children?.find((c) =>
      c.label.startsWith('Listed by no operation'),
    );
    expect(row?.label).toBe('Listed by no operation ×2');
    expect(row?.children?.map((c) => c.label)).toEqual(['Keyway ×2']);
    expect((holders[0]?.children ?? []).map((c) => c.label)).toEqual([
      'PlanarFace ×3',
      'PocketV2 ×1',
      'Listed by no operation ×2',
    ]);
  });
});
