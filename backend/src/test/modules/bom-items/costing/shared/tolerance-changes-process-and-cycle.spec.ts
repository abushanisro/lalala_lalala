import { readFileSync } from 'fs';
import { join } from 'path';
import { runMachiningCalculator } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator';
import { machiningLookupSeeds } from '../../../../../modules/bom-items/costing/machining/calculators/machining-lookup-seeds';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import type { MHRRateInput } from '../../../../../modules/bom-items/costing/shared/core/cost-engine';
import { featureInstances, resolveFeatureRequirements, type ManualTolerance } from '../../../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import { evaluateMachiningNeed, resolveOperationLinks } from '../../../../../modules/bom-items/costing/shared/tolerance/machining-need';
import { resolveCapabilityTable, resolveCompanyCapability, resolveIsoTable } from '../../../../../modules/bom-items/costing/shared/tolerance/process-capability';
import { priceSecondaryMachining } from '../../../../../modules/bom-items/costing/shared/tolerance/secondary-machining-cost';
import {
  readMachiningMemoryCsv,
  realCapabilityRules,
  realGrindingParams,
  realSurfaceGrindingParams,
} from '../machining/real-reference-tables';
import { workbookFixture } from '../machining/workbook-fixture';

// Real data: memory/ capability, ISO 286, operation links, the machining
// calculators (machining-calculators.json), tblDrilling / tblReaming /
// tblReciprocatingSurfaceGrinding. The machine rates are inputs to this pure
// function (HR Rates rows are not available offline); every expectation is
// derived from the calculator runs, never from a copied number.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readCsv } = require('../../../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../../../memory');
const csv = (rel: string): Array<Record<string, any>> => readCsv(join(MEM, rel)).rows;

const capability = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'));
const iso = resolveIsoTable(csv('Standards/lookup/iso286_standard_tolerances.csv'));
const links = resolveOperationLinks(csv('machining/lookup/operation_capability_process.csv'));
const calculators = specAsCalculators();
const reamTable = readMachiningMemoryCsv('lookup/tblReaming.csv').map((r) => ({
  ...r, Hardness: Number(r['Hardness']), DiameterMm: Number(r['DiameterMm']),
  CuttingSpeedMPerMin: Number(r['CuttingSpeedMPerMin']), FeedMm: Number(r['FeedMm']),
}));
const lookupContext = {
  matClass: 'aluminum' as const,
  workbook: workbookFixture(),
  reamTable,
  surfaceGrindingParams: realSurfaceGrindingParams('30.11'),
  capabilityRules: realCapabilityRules(),
};

const machine = (machineClass: string, machineName: string, rate: number): MHRRateInput => ({
  rate, source: 'mhr_database', machineClass, machineName, commodityCode: null, labourRate: 30, operators: 1, setupTimeHr: 1,
});
// The mill's own spindle limit (mhr_records.specs spindle_speed_rpm, migration 1136): its drilling and reaming are capped at it.
const mill = { ...machine('3_axis_mill', 'Mill A', 60), maxSpindleRpm: 8000 };
const grinder = machine('reciprocating_surface_grinder', 'Grinder B', 45);
const machineFor = (calc: string) => (calc === 'Surface Grinding' ? grinder : ['Drilling', 'Reaming', 'Step Drilling'].includes(calc) ? mill : undefined);


// A milled part's planar face stated as a roughness: does the finer operation it needs change the process lines and the cycle time?
const graph = {
  features: [
    { id: 'planar_face', feature_type: 'PlanarFace', variant: 'default', occurrences: [
      { face_ids: [0], source_face_stable_ids: ['p'], extent_mm: 50, extents_mm: [50, 40, 0] },
    ] },
  ],
};
const inst = featureInstances(graph);
const faceKey = inst.find((i) => i.label === 'PlanarFace:1')!.key!;
const costContext = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };

/** The part's finer operations when its face must hold this Ra (um), a milled part: judged by the operation that makes it. */
function costedAtRa(ra: number | null) {
  const manual: ManualTolerance[] = ra == null ? [] : [{ featureKey: faceKey, category: 'roughness', value: ra }];
  const need = evaluateMachiningNeed({
    primaryProcess: 'Milling',
    features: resolveFeatureRequirements({ instances: inst, manual, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
    capability, iso, links,
  });
  const priced = priceSecondaryMachining({
    need, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext,
  });
  return { need, priced, minutes: priced.lines.reduce((t, l) => t + l.cycleTimeMin, 0), cost: priced.lines.reduce((t, l) => t + l.totalCost, 0) };
}

describe('a roughness entered on a milled face changes the process and the cycle time only when milling cannot hold it', () => {
  const none = costedAtRa(null), held = costedAtRa(1.6), fine = costedAtRa(0.4);

  it('milling holds Ra 1.6 um (its finest): no finer operation, no added line, no added time', () => {
    expect(held.priced.lines).toEqual([]);
    expect(held.minutes).toBe(0);
    expect(held.minutes).toBe(none.minutes);
  });

  it('Ra 0.4 um is finer than milling holds: a finer operation is chosen and costed', () => {
    const face = fine.priced.features.find((f) => f.label === 'PlanarFace:1')!;
    expect(face.chosen.length).toBeGreaterThan(0);
    expect(fine.priced.lines.length).toBeGreaterThan(0);
    expect(fine.minutes).toBeGreaterThan(held.minutes);
    expect(fine.cost).toBeGreaterThan(held.cost);
  });

  it('the added line is on the finer operation\'s own machine, with its calculator run behind it', () => {
    const line = fine.priced.lines[0]!;
    expect(line.machineClass).toBe('reciprocating_surface_grinder');
    expect(line.calculationTrace?.length ?? 0).toBeGreaterThan(0);
    expect(line.featureBreakdown?.map((r) => r.name)).toContain('PlanarFace:1');
  });

  it('a finer value never costs less than a coarser one', () => {
    const at = (ra: number) => costedAtRa(ra).cost;
    expect(at(0.2)).toBeGreaterThanOrEqual(at(0.4));
    expect(at(0.4)).toBeGreaterThanOrEqual(at(1.6));
  });
});
