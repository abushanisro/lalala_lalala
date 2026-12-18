import {
  buildOperationSequence,
  type OperationLine,
} from '../../../../../../modules/bom-items/costing/machining/operation/operation-sequencer';
import { specAsCalculators } from '../../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { timeOperations } from '../../../../../../modules/bom-items/costing/machining/operation/time-operations';
import { workbookFixture } from '../workbook-fixture';

const CALCS = specAsCalculators();
const TEST_MACHINE = {
  'Max Spindle Speed': { value: 10000, source: 'Machine: test spindle_speed_rpm' },
};
const ALUMINIUM = {
  toolDiameterMm: 10,
  teeth: 3,
  cuttingSpeedMPerMin: 183,
  feedPerToothPerDiameter: 0.008,
};
const slot = (...occurrences: object[]) => ({
  id: `Slot-radial_c${occurrences.length}`,
  feature_type: 'Slot',
  variant: 'radial',
  occurrences,
});
const timed = (features: unknown[]): OperationLine[] =>
  timeOperations(
    buildOperationSequence(features, {
      matClass: 'aluminum',
      machinabilityFactor: 1,
      calculators: CALCS,
      removalRateMm3PerMin: 60000,
      finishing: ALUMINIUM,
      workbook: workbookFixture(),
    }),
    CALCS,
    TEST_MACHINE,
  );
const cadSizes = (op: OperationLine | undefined) =>
  (op?.trace ?? [])
    .filter((s) => s.kind === 'input' && /^CAD/.test(String(s.source)))
    .map((s) => [s.fieldName, s.value, s.source]);
const slotting = (ops: OperationLine[]) =>
  ops.find((o) => o.name === 'Slot Milling' || o.name === 'Plunge Milling');

const SLIT = {
  face_ids: [45, 46],
  extents_mm: [8, 6, 2],
  material_removed_mm3: 96,
  length_mm: 8,
  width_mm: 2,
  depth_mm: 6,
  through_wall: true,
  opening: 'slit',
};
const FLOORED = {
  face_ids: [1, 2, 3],
  extents_mm: [8, 2, 0],
  depth_mm: 6,
  material_removed_mm3: 96,
};

describe('a slot through the wall of a turned part is milled at its own width, not at the width of its walls', () => {
  it('is one slotting operation on the feature, sized by the length, the gap and the wall thickness the CAD states', () => {
    const ops = timed([slot(SLIT)]);
    const op = slotting(ops);
    expect(op).toMatchObject({ source: 'feature', cadFeatureType: 'Slot', count: 1 });
    expect(op!.missing).toBeUndefined();
    expect(op!.timeSec).toBeGreaterThan(0);
    expect(cadSizes(op)).toEqual([
      ['Slot Length', 8, 'CAD: slot length'],
      ['Slot Width', 2, 'CAD: slot width'],
      ['Slot Depth', 6, 'CAD: the thickness of the wall the slot goes through'],
      ['Slots', 1, 'CAD: slots of this size'],
      [
        'Cutter Diameter',
        2,
        "CAD: slot width 2 mm, narrower than the material's end mill",
      ],
    ]);
  });

  it('takes the same time as the same cut given as a slot with a floor', () => {
    expect(slotting(timed([slot(SLIT)]))!.timeSec).toBeCloseTo(
      slotting(timed([slot(FLOORED)]))!.timeSec!,
      9,
    );
  });

  it('read from the box alone it would have been a slot 6 wide: the stated size is what is used', () => {
    const { through_wall: _stated, ...boxOnly } = SLIT;
    const wide = slotting(timed([slot(boxOnly)]));
    expect(
      cadSizes(wide)
        .filter(([name]) => name === 'Slot Width')
        .map(([, value]) => value),
    ).toEqual([6]);
  });

  it('a through-wall slot with no stated size is a named gap, never sized from its walls', () => {
    const ops = timed([slot({ ...SLIT, width_mm: null })]);
    expect(ops.find((o) => o.name === 'Slot Milling')).toMatchObject({
      timeSec: 0,
      missing: 'the CAD length, width and depth of every slot',
    });
  });

  it('groups slots of one size and keeps another size apart', () => {
    const bayonet = {
      ...SLIT,
      face_ids: [5, 6],
      length_mm: 15.1,
      width_mm: 3,
      depth_mm: 1.7,
      opening: 'open',
      extents_mm: [9, 7, 2],
    };
    const ops = timed([slot(bayonet, { ...bayonet, face_ids: [7, 8] }, SLIT)]).filter(
      (o) => o.name === 'Slot Milling' || o.name === 'Plunge Milling',
    );
    expect(ops.map((o) => o.count).sort()).toEqual([1, 2]);
  });
});
