import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import type { MHRRateInput } from '../../../../../modules/bom-items/costing/shared/core/cost-engine';
import { featureInstances } from '../../../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import type { MachiningNeedResult } from '../../../../../modules/bom-items/costing/shared/tolerance/machining-need';
import { priceSecondaryMachining } from '../../../../../modules/bom-items/costing/shared/tolerance/secondary-machining-cost';

const calculators = specAsCalculators();
const mill: MHRRateInput = {
  maxSpindleRpm: 8000,
  rate: 60,
  source: 'mhr_database',
  machineClass: '3_axis_mill',
  machineName: 'Mill A',
  commodityCode: null,
  labourRate: 30,
  operators: 1,
  setupTimeHr: 1,
};
const machineFor = (calc: string) =>
  ['Fine Finish Milling', 'Contouring'].includes(calc) ? mill : undefined;
const finishing = {
  toolDiameterMm: 10,
  teeth: 4,
  cuttingSpeedMPerMin: 300,
  feedPerToothPerDiameter: 0.01,
};
const costContext = {
  qairPerHr: 0,
  inspTimeMin: 0,
  samplingRate: 0,
  yieldPct: 1,
  netMatCost: 0,
  netWeightKg: 0,
  scrapPricePerKg: 0,
};

const graph = (area: number) => ({
  features: [
    {
      id: 'planar_face',
      feature_type: 'PlanarFace',
      variant: 'default',
      occurrences: [
        {
          face_ids: [0],
          source_face_stable_ids: ['p'],
          area_mm2: area,
          extents_mm: [50, 40, 0],
        },
      ],
    },
    {
      id: 'curved_wall',
      feature_type: 'CurvedWall',
      variant: 'default',
      occurrences: [
        {
          face_ids: [1],
          source_face_stable_ids: ['w'],
          area_mm2: area,
          extents_mm: [50, 10, 0],
        },
      ],
    },
  ],
});
const needOf = (inst: ReturnType<typeof featureInstances>): MachiningNeedResult =>
  ({
    primaryProcess: 'Forging',
    machiningRequired: true,
    features: inst.map((i) => ({
      featureKey: i.key,
      label: i.label,
      featureType: i.featureType,
      faceIds: i.faceIds,
      featureId: i.featureId,
      occurrenceIndex: i.occurrenceIndex,
      verdict: 'needs_machining',
      primaryProcess: 'Forging',
      achieved: [],
      assumed: { process: 'Forging', holds: [] },
      reasons: [],
      requirements: [],
      forming: null,
      candidates: [
        {
          operation:
            i.featureType === 'PlanarFace' ? 'Fine Finish Milling' : 'Contouring',
          capabilityProcess: 'Milling',
          detail: [],
        },
      ],
      rejected: [],
      shortCategories: [],
    })),
  }) as unknown as MachiningNeedResult;
const price = (area: number, ctx: Record<string, unknown> = { finishing }) => {
  const inst = featureInstances(graph(area));
  return priceSecondaryMachining({
    need: needOf(inst),
    instances: inst,
    calculators,
    lookupContext: { matClass: 'aluminum', ...ctx },
    machineFor,
    batchSize: 100,
    costContext,
  });
};

describe('faces and walls machined after the primary process', () => {
  it('a planar face and a curved wall are priced on the mill, each over its CAD area', () => {
    const r = price(2000);
    expect(r.warnings).toEqual([]);
    expect(r.features.map((f) => f.chosen.map((c) => c.operation))).toEqual([
      ['Fine Finish Milling'],
      ['Contouring'],
    ]);
    for (const f of r.features) expect(f.chosen[0]!.sec).toBeGreaterThan(0);
    expect(r.lines.map((l) => `${l.machineName}: ${l.process}`).sort()).toEqual([
      'Mill A: Contouring',
      'Mill A: Fine Finish Milling',
    ]);
  });

  it('a larger face takes longer', () => {
    const small = price(1000).features[0]!.chosen[0]!.sec;
    const large = price(4000).features[0]!.chosen[0]!.sec;
    expect(large).toBeGreaterThan(small);
  });

  it('with no end mill for the material the faces are named unpriced, never free', () => {
    const r = price(2000, {});
    expect(r.features.every((f) => f.chosen.length === 0)).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/tblMillingFinishing has no end mill/);
  });
});
