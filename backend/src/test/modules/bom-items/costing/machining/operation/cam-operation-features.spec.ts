import { BomItemCostingService } from '../../../../../../modules/bom-items/bom-item-costing.service';
import { STATED_BY_THE_PROGRAMS, camOperationFeatures, fromTheCatalog, instanceNames } from '../../../../../../modules/bom-items/costing/machining/operation/cam-operation-features';

// A made-up part: four planar faces, two pockets, a curved surface, three holes (one of two faces), an edge.
const features = [
  { id: 'PlanarFace-default', feature_type: 'PlanarFace', occurrences: [{ face_ids: [1] }, { face_ids: [2] }, { face_ids: [3] }, { face_ids: [4] }] },
  { id: 'PocketV2-default', feature_type: 'PocketV2', occurrences: [{ face_ids: [10, 11] }, { face_ids: [12] }] },
  { id: 'CurvedSurface-default', feature_type: 'CurvedSurface', occurrences: [{ face_ids: [20, 21] }] },
  { id: 'SimpleHole-blind_d4', feature_type: 'SimpleHole', occurrences: [{ face_ids: [30, 31] }, { face_ids: [32] }] },
  { id: 'SimpleHole-through_d6', feature_type: 'SimpleHole', occurrences: [{ face_ids: [33] }] },
  { id: 'Edge-round', feature_type: 'Edge', occurrences: [{ face_ids: [40] }] },
];
const catalog = [
  '5 Axis Mill:Facing//PlanarFace', '5 Axis Mill:Rough Milling//PlanarFace', '5 Axis Mill:Rough Milling//PocketV2', '5 Axis Mill:Rough Milling//CurvedSurface',
  '5 Axis Mill:Rough Milling//SimpleHole', '5 Axis Mill:General Mill Finishing//PlanarFace', '5 Axis Mill:General Mill Finishing//CurvedSurface',
  '5 Axis Mill:Contouring//CurvedSurface', '5 Axis Mill:Drilling//SimpleHole', '5 Axis Mill:Rounding//SimpleHole:Rounding//Edge',
  '3 Axis Mill:Rough Milling//PocketV2',
];
const made = (operations: { operation: string; faceIds: number[] }[], over: Partial<Parameters<typeof camOperationFeatures>[0]> = {}) =>
  camOperationFeatures({ operations, features, catalog, process: '5 Axis Mill', ...over });
const listed = (groups: ReturnType<typeof made>, operation: string) =>
  (groups.get(operation) ?? []).map((g) => `${g.featureType} ×${g.instances.length}`);

describe('the features each catalog operation of a milled route makes', () => {
  it('names every feature instance once, the same wherever it is listed', () => {
    const names = instanceNames(features);
    expect(names.get('PlanarFace-default#3')).toEqual({ featureType: 'PlanarFace', label: 'PlanarFace:4' });
    // Two groups of one type are numbered on, not from 1 again.
    expect(names.get('SimpleHole-through_d6#0')?.label).toBe('SimpleHole:3');
    expect(names.size).toBe(11);
  });

  it('lists under an operation the features of the faces its programs state', () => {
    const groups = made([{ operation: 'Contouring', faceIds: [20, 21] }, { operation: 'Drilling', faceIds: [30, 31, 33] }, { operation: 'Rounding', faceIds: [40] }]);
    expect(listed(groups, 'Contouring')).toEqual(['CurvedSurface ×1']);
    // A hole of two faces is one instance; the hole its programs do not state is not listed.
    expect(groups.get('Drilling')).toEqual([{
      operation: 'Drilling', featureType: 'SimpleHole', reason: STATED_BY_THE_PROGRAMS,
      instances: [{ label: 'SimpleHole:1', featureId: 'SimpleHole-blind_d4', occurrenceIndex: 0 }, { label: 'SimpleHole:3', featureId: 'SimpleHole-through_d6', occurrenceIndex: 0 }],
    }]);
    expect(listed(groups, 'Rounding')).toEqual(['Edge ×1']);
  });

  it('lists under an operation planned from the shape the features the catalog gives the machine it for, that no program states', () => {
    const groups = made([
      { operation: 'Rough Milling', faceIds: [] }, { operation: 'General Mill Finishing', faceIds: [] }, { operation: 'Facing', faceIds: [] },
      { operation: 'Contouring', faceIds: [20] }, { operation: 'Drilling', faceIds: [30, 32, 33] },
    ]);
    // The curved surface is contoured and the holes are drilled by programs that say so: roughing and finishing list neither.
    expect(listed(groups, 'Rough Milling')).toEqual(['PlanarFace ×4', 'PocketV2 ×2']);
    expect(listed(groups, 'General Mill Finishing')).toEqual(['PlanarFace ×4']);
    expect(listed(groups, 'Facing')).toEqual(['PlanarFace ×4']);
    expect(groups.get('Rough Milling')?.[1]?.reason).toBe(fromTheCatalog('5 Axis Mill', 'Rough Milling', 'PocketV2'));
    expect(groups.get('Rough Milling')?.[1]?.reason).toContain('which of them it cuts is not stated');
  });

  it('reads the catalog of the machine the route is on, and its compound rows', () => {
    const operations = [{ operation: 'Rough Milling', faceIds: [] }, { operation: 'Rounding', faceIds: [] }];
    // A 3 axis mill's catalog gives Rough Milling for pockets only.
    expect(listed(made(operations, { process: '3 Axis Mill' }), 'Rough Milling')).toEqual(['PocketV2 ×2']);
    // "Rounding//SimpleHole:Rounding//Edge": the edge of a hole, a step of a compound feature.
    expect(listed(made(operations), 'Rounding')).toEqual(['Edge ×1']);
  });

  it('never mixes the two sources in one operation, and never guesses', () => {
    // An operation that states some faces lists those features only, whatever the catalog would add.
    const groups = made([{ operation: 'Rough Milling', faceIds: [10] }]);
    expect(listed(groups, 'Rough Milling')).toEqual(['PocketV2 ×1']);
    // No catalog read: only what the programs state.
    expect(made([{ operation: 'Rough Milling', faceIds: [] }], { catalog: null }).size).toBe(0);
    // Faces of no feature, an operation the catalog does not give the machine, a part with no features: nothing is listed.
    expect(made([{ operation: 'Contouring', faceIds: [999] }]).has('Contouring')).toBe(false);
    expect(made([{ operation: 'Wire EDM', faceIds: [] }]).has('Wire EDM')).toBe(false);
    expect(camOperationFeatures({ operations: [{ operation: 'Rough Milling', faceIds: [] }], features: [], catalog, process: '5 Axis Mill' }).size).toBe(0);
    expect(camOperationFeatures({ operations: [{ operation: 'Rough Milling', faceIds: [] }], features: null, catalog, process: '5 Axis Mill' }).size).toBe(0);
  });

  it('lists every instance under at most the operations that make it, each instance once an operation', () => {
    const groups = made([{ operation: 'Drilling', faceIds: [30, 31, 30, 31, 32] }]);
    const instances = groups.get('Drilling')?.[0]?.instances ?? [];
    expect(instances.map((i) => i.label)).toEqual(['SimpleHole:1', 'SimpleHole:2']);
  });

  it('stays fast on a part of a hundred thousand faces: a face is looked up, not searched for', () => {
    // 50,000 instances of two faces each, twelve feature types; twenty operations, half of them stating 5,000 faces each.
    const types = Array.from({ length: 12 }, (_, i) => `Type${i}`);
    const big = types.map((t, ti) => ({
      id: `${t}-default`, feature_type: t,
      occurrences: Array.from({ length: 50_000 / types.length | 0 }, (_, k) => { const f = 2 * (ti * 10_000 + k); return { face_ids: [f, f + 1] }; }),
    }));
    const bigCatalog = types.flatMap((t) => ['Rough Milling', 'General Mill Finishing', 'Facing'].map((op) => `5 Axis Mill:${op}//${t}`));
    const operations = [
      ...Array.from({ length: 10 }, (_, i) => ({ operation: `Stated ${i}`, faceIds: Array.from({ length: 5_000 }, (_, k) => 2 * (i * 10_000 + k)) })),
      ...['Rough Milling', 'General Mill Finishing', 'Facing'].map((operation) => ({ operation, faceIds: [] as number[] })),
    ];
    const before = process.cpuUsage();
    const groups = camOperationFeatures({ operations, features: big, catalog: bigCatalog, process: '5 Axis Mill' });
    const spent = process.cpuUsage(before);
    expect(groups.get('Stated 3')?.[0]?.instances.length).toBe(4_166);
    expect(groups.get('Rough Milling')?.reduce((n, g) => n + g.instances.length, 0)).toBe(49_992 - 10 * 4_166 + 0);
    // Processor time, not the clock: a loaded machine does not fail it. A search for each face would take minutes here.
    expect((spent.user + spent.system) / 1000).toBeLessThan(3_000);
  });

  it('is put on the lines of the machine by the costing service: each CAM line of a catalog operation lists its features', () => {
    interface Line {
      process: string; machineClass: string; hostMachineClass?: string;
      camTime?: { operations: { operation?: string; faceIds?: number[] }[] };
      featureBreakdown?: { name: string; occurrenceRefs?: { featureId: string; occurrenceIndex: number }[] }[];
      featureOperations?: { operation: string | null; featureType: string; instances: { label: string }[]; reason: string }[];
    }
    const service = Object.create(BomItemCostingService.prototype) as {
      attachCamOperationFeatures(lines: Line[], cls: string, features: readonly unknown[] | undefined, catalog: readonly string[] | null): void;
    };
    const rough: Line = { process: 'Rough Milling', machineClass: '5_axis_mill', hostMachineClass: '5_axis_mill', camTime: { operations: [{ operation: 'Rough Milling' }, { operation: 'Rough Milling' }] } };
    const contour: Line = { process: 'Contouring', machineClass: '5_axis_mill', hostMachineClass: '5_axis_mill', camTime: { operations: [{ operation: 'Contouring', faceIds: [20] }, { operation: 'Contouring', faceIds: [21, 20] }] } };
    // A line whose rows already name feature instances (a thread's tapped holes) keeps them.
    const tapping: Line = {
      process: 'Tapping', machineClass: '5_axis_mill', hostMachineClass: '5_axis_mill', camTime: { operations: [{ operation: 'Tapping', faceIds: [30] }] },
      featureBreakdown: [{ name: 'M6', occurrenceRefs: [{ featureId: 'SimpleHole-blind_d4', occurrenceIndex: 0 }] }],
    };
    // Another machine's line, a line no program times, and the part's setup: none is given a list.
    const lathe: Line = { process: 'Rough Turning', machineClass: '2_axis_lathe', camTime: { operations: [{ operation: 'Rough Milling' }] } };
    const deburr: Line = { process: 'Deburring', machineClass: 'manual_deburr' };
    const setup: Line = { process: 'Part Setup', machineClass: '5_axis_mill', hostMachineClass: '5_axis_mill' };
    const lines = [setup, rough, contour, tapping, lathe, deburr];
    service.attachCamOperationFeatures(lines, '5_axis_mill', features, catalog);
    const of = (l: Line) => (l.featureOperations ?? []).map((g) => `${g.featureType} ×${g.instances.length}`);
    expect(of(rough)).toEqual(['PlanarFace ×4', 'PocketV2 ×2', 'SimpleHole ×2']);
    expect(of(contour)).toEqual(['CurvedSurface ×1']);
    expect(rough.featureOperations?.[0]?.operation).toBe('Rough Milling');
    for (const untouched of [tapping, lathe, deburr, setup]) expect(untouched.featureOperations).toBeUndefined();
    // No features analysed: nothing is put on any line.
    const bare: Line = { ...rough, featureOperations: undefined };
    service.attachCamOperationFeatures([bare], '5_axis_mill', undefined, catalog);
    expect(bare.featureOperations).toBeUndefined();
  });
});
