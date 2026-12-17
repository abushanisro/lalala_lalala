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

const graph = {
  features: [
    { id: 'simple_hole_through', feature_type: 'SimpleHole', variant: 'through', occurrences: [
      { face_ids: [1], source_face_stable_ids: ['a'], diameter_mm: 10, depth_mm: 20 },
      { face_ids: [2], source_face_stable_ids: ['b'], diameter_mm: 8, depth_mm: 10 },
    ] },
    { id: 'planar_face', feature_type: 'PlanarFace', variant: 'default', occurrences: [
      { face_ids: [0], source_face_stable_ids: ['p'], extent_mm: 50, extents_mm: [50, 40, 0] },
    ] },
  ],
};
const inst = featureInstances(graph);
const key = (l: string) => inst.find((i) => i.label === l)!.key!;
const manual: ManualTolerance[] = [
  { featureKey: key('SimpleHole:1'), category: 'diamTolerance', value: 0.009 },
  { featureKey: key('PlanarFace:1'), category: 'flatness', value: 0.03 },
];
const need = evaluateMachiningNeed({
  primaryProcess: 'High Pressure Die Casting',
  features: resolveFeatureRequirements({ instances: inst, manual, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
  capability, iso, links,
});
const costContext = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };
const result = priceSecondaryMachining({ need, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext });
const pick = (l: string) => result.features.find((f) => f.label === l)!;

describe('priceSecondaryMachining (real calculators and tables)', () => {
  it('the IT7 hole is reamed: the cheapest priced capable operation; Boring has no calculator', () => {
    const hole = pick('SimpleHole:1');
    // A cast (cored) hole: finishing only.
    expect(hole.chosen.map((c) => c.operation)).toEqual(['Reaming']);
    expect(hole.chosen[0]!.sec).toBeGreaterThan(0);
    // Boring has a calculator since migration 1139; this test gives it no machine, so it is named unpriced for that.
    expect(hole.unpriced.find((u) => u.operation === 'Boring')?.reason).toMatch(/no HR Rates machine for Boring/);
    for (const p of hole.priced) expect(p.runCost).toBeGreaterThanOrEqual(hole.chosen[0]!.runCost);
  });

  it('the IT7 face is surface ground with its measured length and width', () => {
    const face = pick('PlanarFace:1');
    expect(face.chosen.map((c) => c.calculator)).toEqual(['Surface Grinding']);
    const trace = result.lines.find((l) => l.machineClass === 'reciprocating_surface_grinder');
    expect(trace).toBeDefined();
  });

  it('one line per machine and operation, named by the operation; rows are the features', () => {
    expect(result.lines.map((l) => `${l.machineName}: ${l.process}`).sort()).toEqual(['Grinder B: Finish Plunge Grinding', 'Mill A: Reaming']);
    const millLine = result.lines.find((l) => l.machineName === 'Mill A')!;
    expect(millLine.processGroup).toBe('Machining');
    expect(millLine.processRoute).toBe('3 Axis Mill');
    expect(millLine.operation).toBe('Reaming');
    expect(millLine.featureBreakdown).toEqual([
      expect.objectContaining({ name: 'SimpleHole:1', occurrenceRefs: [{ featureId: 'simple_hole_through', occurrenceIndex: 0 }] }),
    ]);
    // Cost = machine + labour x crew over the calculator time, plus setup / batch.
    const sec = pick('SimpleHole:1').chosen[0]!.sec;
    const setupMin = 60 / 100;
    expect(millLine.totalCost).toBeCloseTo(((60 + 30) * (sec / 60 + setupMin)) / 60, 1);
  });

  // The calculation behind the line goes on it, so a saved line reopens its calculator with the inputs it was costed from (migration 1097).
  it('a line carries the calculator run its time is, with its inputs and their sources', () => {
    const millLine = result.lines.find((l) => l.machineName === 'Mill A');
    const trace = millLine?.calculationTrace ?? [];
    expect(millLine?.calculatorId).toBeTruthy();
    expect(trace.length).toBeGreaterThan(0);
    expect(trace.filter((st) => st.kind === 'input').every((st) => !!st.source)).toBe(true);
    // One feature: its own run, unprefixed (several features: one group each, summed).
    expect(trace.some((st) => st.group)).toBe(false);
  });

  it('part handling between setups joins the first line on its machine, once', () => {
    const handled = priceSecondaryMachining({
      need, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext,
      handling: { '3_axis_mill': { sec: 20, name: 'Reorient 2 × 10 s' } },
    });
    const plain = result.lines.find((l) => l.machineName === 'Mill A')!;
    const line = handled.lines.find((l) => l.machineName === 'Mill A')!;
    expect(line.featureBreakdown!.map((r) => r.name)).toContain('Reorient 2 × 10 s');
    expect(line.cycleTimeMin).toBeCloseTo(plain.cycleTimeMin + 20 / 60, 3);
    expect(handled.lines.find((l) => l.machineName === 'Grinder B')!.featureBreakdown!.map((r) => r.name)).not.toContain('Reorient 2 × 10 s');
  });

  // A machined part's own machine (alreadySetUp): the part is set up on it already, so a finer operation it runs adds its time only.
  it('a line on a machine the part is already set up on charges no setup and no handling again; another machine charges its own', () => {
    const hosted = priceSecondaryMachining({
      need, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext,
      handling: { '3_axis_mill': { sec: 20, name: 'Reorient 2 × 10 s' } }, alreadySetUp: ['3_axis_mill'],
    });
    const plain = result.lines.find((l) => l.machineName === 'Mill A')!;
    const line = hosted.lines.find((l) => l.machineName === 'Mill A')!;
    expect(plain.setupCost).toBeGreaterThan(0);
    expect(line).toMatchObject({ setupCost: 0, setupTimeMin: 0, runCost: plain.runCost, totalCost: plain.runCost, cycleTimeMin: plain.cycleTimeMin });
    expect(line.featureBreakdown!.map((r) => r.name)).toEqual(['SimpleHole:1']);
    expect(hosted.lines.find((l) => l.machineName === 'Grinder B')).toEqual(result.lines.find((l) => l.machineName === 'Grinder B'));
  });

  it('on a machined part an operation its own machine runs is chosen before a cheaper-running one on another machine', () => {
    // Gun drilling the hole runs for less than reaming it (a far cheaper machine here), on a machine the part would have to be moved to and set up on.
    const numeric = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v !== '' && Number.isFinite(Number(v)) ? Number(v) : v]));
    const gunDrill = machine('gun_drill', 'Gun Drill C', 1);
    const both = (alreadySetUp?: string[]) => priceSecondaryMachining({
      need, instances: inst, calculators, lookupContext: { ...lookupContext, gunDrillTable: readMachiningMemoryCsv('lookup/tblGunDrilling.csv').map(numeric) },
      machineFor: (calc) => (calc === 'Gun Drilling' ? gunDrill : machineFor(calc)), batchSize: 100, costContext, ...(alreadySetUp ? { alreadySetUp } : {}),
    }).features.find((f) => f.label === 'SimpleHole:1')!;
    const cheaper = both().priced.find((p) => p.operation === 'Gun Drilling')!, reaming = both().priced.find((p) => p.operation === 'Reaming')!;
    expect(cheaper.runCost).toBeLessThan(reaming.runCost);
    // After a casting every machine is a new setup: the cheapest run is chosen, as before.
    expect(both().chosen.map((c) => c.operation)).toEqual(['Gun Drilling']);
    expect(both(['3_axis_mill']).chosen.map((c) => c.operation)).toEqual(['Reaming']);
    // Set up on neither: no preference.
    expect(both(['5_axis_mill']).chosen.map((c) => c.operation)).toEqual(['Gun Drilling']);
  });

  it('a bore finer than reaming holds is ground inside: timed with Internal Grinding at its own diameter and depth, on the internal grinder', () => {
    // The capabilities as the application reads them: the reference under the company's rule (migrations 1195 and 1198), which holds
    // no operation of a machining centre finer than 0.005 mm.
    const migration = (file: string) => readFileSync(join(__dirname, '../../../../../../migrations', file), 'utf8').replace(/''/g, "'");
    const first = migration('1195_company_tolerance_capability.sql'), second = migration('1198_company_tolerance_rule_machine_operations.sql');
    const rule = [
      ...(JSON.parse(first.slice(first.indexOf('{"table_name"'), first.indexOf("}'::jsonb") + 1)) as { rows: Array<Record<string, unknown>> }).rows,
      ...(JSON.parse(second.slice(second.indexOf("jsonb_array_elements('[") + "jsonb_array_elements('".length, second.indexOf("]'::jsonb") + 1)) as Array<Record<string, unknown>>),
    ];
    const ruled = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability(rule));
    // +/-0.002 mm on the 10 mm hole is IT4: of the hole's finishing operations only cylindrical grinding is graded to hold it.
    const fine = evaluateMachiningNeed({
      primaryProcess: 'High Pressure Die Casting',
      features: resolveFeatureRequirements({ instances: inst, manual: [{ featureKey: key('SimpleHole:1'), category: 'diamTolerance', value: 0.002 }], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability: ruled, iso, links,
    });
    const candidates = fine.features.find((f) => f.label === 'SimpleHole:1')!.candidates;
    expect([...new Set(candidates.map((c) => c.capabilityProcess))]).toEqual(['Cylindrical Grinding']);
    expect(candidates.map((c) => c.operation).sort()).toEqual(['ID Finish Plunge Grinding', 'ID Finish Traverse Grinding']);

    const internal = machine('internal_grinder', 'Internal Grinder D', 50), outside = machine('cylindrical_grinder', 'Cylindrical Grinder E', 50);
    const ground = (context: typeof lookupContext & { internalGrindingParams?: unknown }) => priceSecondaryMachining({
      need: fine, instances: inst, calculators, lookupContext: context as never, batchSize: 100, costContext, needs: 'a finer operation',
      machineFor: (calc) => (calc === 'Internal Grinding' ? internal : calc === 'Cylindrical Grinding' ? outside : machineFor(calc)),
    });
    const priced = ground({ ...lookupContext, internalGrindingParams: realGrindingParams('tblInternalGrinding', '30.11') });
    const hole = priced.features.find((f) => f.label === 'SimpleHole:1')!;
    expect(hole.unpriced).toEqual([]);
    expect(hole.chosen.map((c) => [c.calculator, c.machine.machineName])).toEqual([['Internal Grinding', 'Internal Grinder D']]);
    // The time is the Internal Grinding calculator's own, run on the bore as measured: never the outside-diameter calculator's.
    const expected = runMachiningCalculator(calculators, 'Internal Grinding', {
      'Grind Diameter': { value: 10, source: 'x' }, 'Grind Length': { value: 20, source: 'x' }, Surfaces: { value: 1, source: 'x' },
      ...machiningLookupSeeds('Internal Grinding', { ...lookupContext, internalGrindingParams: realGrindingParams('tblInternalGrinding', '30.11') } as never, {})!.seeds,
    });
    expect(expected.sec).toBeGreaterThan(0);
    expect(hole.chosen[0]!.sec).toBeCloseTo(expected.sec!, 6);
    expect(priced.lines.map((l) => l.machineName)).toEqual(['Internal Grinder D']);
    expect(priced.warnings).toEqual([]);

    // Where the internal grinding data of the material is not staged, it is not priced, and says so: never on a stand-in.
    const without = ground(lookupContext);
    expect(without.features.find((f) => f.label === 'SimpleHole:1')!.chosen).toEqual([]);
    expect(without.warnings.join(' ')).toMatch(/SimpleHole:1 needs a finer operation but no operation could be priced: ID Finish Plunge Grinding \(.*tblInternalGrinding data for aluminum/);
  });

  it('a turned diameter finer than the lathe holds is ground outside: timed with Cylindrical Grinding at its own diameter and length, on the cylindrical grinder', () => {
    // A turned part: one diameter of 20 mm, 30 mm long (the analysis gives a Ring's length as its depth), asked to +/-0.004 mm.
    const turned = featureInstances({ features: [
      { id: 'od', feature_type: 'Ring', variant: 'outer_diameter', diameter_mm: 20, occurrences: [{ face_ids: [0], source_face_stable_ids: ['r'], depth_mm: 30, extent_mm: 30 }] },
    ] });
    // Judged as the application judges a turned part: the diameter against Turning (migration 1199), under the company's rule.
    const migration = (file: string) => readFileSync(join(__dirname, '../../../../../../migrations', file), 'utf8').replace(/''/g, "'");
    const first = migration('1195_company_tolerance_capability.sql'), second = migration('1198_company_tolerance_rule_machine_operations.sql');
    const ruled = resolveCapabilityTable(csv('machining/lookup/tblGtolProcessCapabilities.csv'), resolveCompanyCapability([
      ...(JSON.parse(first.slice(first.indexOf('{"table_name"'), first.indexOf("}'::jsonb") + 1)) as { rows: Array<Record<string, unknown>> }).rows,
      ...(JSON.parse(second.slice(second.indexOf("jsonb_array_elements('[") + "jsonb_array_elements('".length, second.indexOf("]'::jsonb") + 1)) as Array<Record<string, unknown>>),
    ]));
    const fine = evaluateMachiningNeed({
      primaryProcess: 'Machining',
      features: resolveFeatureRequirements({ instances: turned, manual: [{ featureKey: turned[0]!.key!, category: 'diamTolerance', value: 0.004 }], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
      capability: ruled, iso, links, primaryProcessOf: () => 'Turning',
    });
    expect(fine.features[0]!.candidates.map((c) => c.operation)).toEqual(['Cylindrical Grinder']);

    const lathe = machine('2_axis_lathe', 'Lathe F', 55), outside = machine('cylindrical_grinder', 'Cylindrical Grinder E', 50);
    const ground = (context: typeof lookupContext & { grindingParams?: unknown }) => priceSecondaryMachining({
      need: fine, instances: turned, calculators, lookupContext: context as never, batchSize: 100, costContext, needs: 'a finer operation', alreadySetUp: [lathe.machineClass],
      machineFor: (calc) => (calc === 'Cylindrical Grinding' ? outside : undefined),
    });
    const withData = { ...lookupContext, grindingParams: realGrindingParams('tblCylindricalGrinding', '30.11') };
    const priced = ground(withData);
    const od = priced.features[0]!;
    expect(od.unpriced).toEqual([]);
    expect(od.chosen.map((c) => [c.operation, c.calculator, c.machine.machineName])).toEqual([['Cylindrical Grinder', 'Cylindrical Grinding', 'Cylindrical Grinder E']]);
    const expected = runMachiningCalculator(calculators, 'Cylindrical Grinding', {
      'Grind Diameter': { value: 20, source: 'x' }, 'Grind Length': { value: 30, source: 'x' }, Surfaces: { value: 1, source: 'x' },
      ...machiningLookupSeeds('Cylindrical Grinding', withData as never, {})!.seeds,
    });
    expect(expected.sec).toBeGreaterThan(0);
    expect(od.chosen[0]!.sec).toBeCloseTo(expected.sec!, 6);
    // The grinder is another machine than the lathe the part is on: it charges its own setup.
    expect(priced.lines.map((l) => [l.machineName, l.setupCost > 0])).toEqual([['Cylindrical Grinder E', true]]);
    expect(priced.warnings).toEqual([]);

    // Without the material's cylindrical grinding data it is not priced, and says which table is missing.
    expect(ground(lookupContext).warnings.join(' ')).toMatch(/Ring:1 needs a finer operation but no operation could be priced: Cylindrical Grinder \(.*tblCylindricalGrinding data for aluminum/);
  });

  it('a grinding diameter is a measured diameter: a wall, whose size is the longest side of its faces, is not ground as a bore or a shaft', () => {
    const wall = featureInstances({ features: [{ id: 'w', feature_type: 'CurvedWall', variant: 'default', occurrences: [{ face_ids: [0], source_face_stable_ids: ['w'], extent_mm: 40, depth_mm: 12 }] }] });
    const need = (operation: string) => ({ primaryProcess: 'Machining', machiningRequired: true, features: [{
      label: wall[0]!.label, featureKey: wall[0]!.key, featureType: 'CurvedWall', verdict: 'needs_machining' as const, primaryProcess: 'Milling', requirements: [], reasons: [], shortCategories: [],
      forming: null, rejected: [], candidates: [{ operation, capabilityProcess: 'Cylindrical Grinding', detail: [] }],
    }] });
    const grinder = machine('grinder', 'Grinder G', 50);
    const context = { ...lookupContext, grindingParams: realGrindingParams('tblCylindricalGrinding', '30.11'), internalGrindingParams: realGrindingParams('tblInternalGrinding', '30.11') };
    for (const [operation, why] of [
      ['ID Finish Plunge Grinding', /the bore has no measured diameter and depth/],
      ['OD Finish Plunge Grinding', /the feature is not a turned diameter with a measured diameter and length/],
    ] as const) {
      const out = priceSecondaryMachining({ need: need(operation) as never, instances: wall, calculators, lookupContext: context as never, machineFor: () => grinder, batchSize: 100, costContext });
      expect(out.lines).toEqual([]);
      expect(out.warnings.join(' ')).toMatch(why);
    }
  });

  it('a feature no operation can be priced for is a warning that says what it needs, in the caller\'s words', () => {
    const unpriced = (needs?: string) => priceSecondaryMachining({ need, instances: inst, calculators, lookupContext, machineFor: () => undefined, batchSize: 100, costContext, ...(needs ? { needs } : {}) });
    expect(unpriced().warnings.join(' ')).toMatch(/SimpleHole:1 needs machining but no operation could be priced/);
    expect(unpriced('a finer operation').warnings.join(' ')).toMatch(/SimpleHole:1 needs a finer operation but no operation could be priced/);
    expect(unpriced().lines).toEqual([]);
  });

  it('after a casting or a forging, a feature no operation can be priced for is a named gap line: the part cannot exist without it', () => {
    const out = priceSecondaryMachining({ need, instances: inst, calculators, lookupContext, machineFor: () => undefined, batchSize: 100, costContext, gapUnpriced: true });
    const gaps = out.lines.filter((l) => l.physicsGap);
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((l) => l.totalCost === 0)).toBe(true);
    expect(JSON.stringify(gaps.map((l) => l.physicsGap))).toMatch(/SimpleHole:1/);
  });

  it('the as-cast hole is not machined', () => {
    expect(result.features.map((f) => f.label)).not.toContain('SimpleHole:2');
  });
});

describe('a hole the casting cannot form is drilled first', () => {
  // Same holes, now with the casting unable to form them (e.g. below the
  // minimum castable diameter): formability says so for both.
  const needUncast = evaluateMachiningNeed({
    primaryProcess: 'High Pressure Die Casting',
    features: resolveFeatureRequirements({ instances: inst, manual, policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
    capability, iso, links,
    formability: ({ instance }) => (instance.featureType === 'SimpleHole' ? { formable: false, detail: 'below the casting minimum diameter' } : null),
  });
  const priced = priceSecondaryMachining({ need: needUncast, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext });
  const ops = (l: string) => priced.features.find((f) => f.label === l)!.chosen.map((c) => c.operation);

  it('no tolerance: drilled from solid, never reamed, bored or tapped', () => {
    expect(needUncast.features.find((f) => f.label === 'SimpleHole:2')!.forming?.operation).toBe('Drilling');
    expect(needUncast.features.find((f) => f.label === 'SimpleHole:2')!.candidates).toEqual([]);
    expect(ops('SimpleHole:2')).toEqual(['Drilling']);
  });

  it('IT7 tolerance: drilled, then reamed', () => {
    expect(ops('SimpleHole:1')).toEqual(['Drilling', 'Reaming']);
    const drill = priced.lines.find((l) => l.process === 'Drilling')!;
    const ream = priced.lines.find((l) => l.process === 'Reaming')!;
    expect(drill.featureBreakdown!.map((b) => b.name)).toEqual(['SimpleHole:1', 'SimpleHole:2']);
    expect(ream.featureBreakdown!.map((b) => b.name)).toEqual(['SimpleHole:1']);
    // One setup per machine: charged on its first line only.
    expect(drill.setupTimeMin).toBeGreaterThan(0);
    expect(ream.setupTimeMin).toBe(0);
  });
});

describe('a stepped hole is drilled step by step', () => {
  const stepped = featureInstances({ features: [{ id: 'msh', feature_type: 'MultiStepHole', variant: 'stepped', occurrences: [
    { face_ids: [1, 2], source_face_stable_ids: ['s1', 's2'], max_diameter_mm: 8,
      steps: [{ diameter_mm: 8, depth_mm: 4 }, { diameter_mm: 5, depth_mm: 6 }] },
  ] }] });
  const needStepped = evaluateMachiningNeed({
    primaryProcess: 'High Pressure Die Casting',
    features: resolveFeatureRequirements({ instances: stepped, manual: [], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
    capability, iso, links,
    formability: () => ({ formable: false, detail: 'a step below the casting minimum' }),
  });
  const res = priceSecondaryMachining({ need: needStepped, instances: stepped, calculators, lookupContext, machineFor, batchSize: 100, costContext });

  it('Step Drilling is timed as one Step Drilling run per step (the workbook\'s Drilling form at the step\'s own diameter), summed', () => {
    const chosen = res.features[0]!.chosen;
    expect(chosen.map((c) => c.operation)).toEqual(['Step Drilling']);
    expect(chosen[0]!.calculator).toBe('Step Drilling');
    const one = (d: number, depth: number) => priceSecondaryMachining({
      need: evaluateMachiningNeed({
        primaryProcess: 'High Pressure Die Casting',
        features: resolveFeatureRequirements({ instances: featureInstances({ features: [{ id: 'h', feature_type: 'SimpleHole', variant: 'blind',
          occurrences: [{ face_ids: [9], source_face_stable_ids: ['x'], diameter_mm: d, depth_mm: depth }] }] }), manual: [], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
        capability, iso, links, formability: () => ({ formable: false, detail: 'x' }),
      }),
      instances: featureInstances({ features: [{ id: 'h', feature_type: 'SimpleHole', variant: 'blind', occurrences: [{ face_ids: [9], source_face_stable_ids: ['x'], diameter_mm: d, depth_mm: depth }] }] }),
      calculators, lookupContext, machineFor, batchSize: 100, costContext,
    }).features[0]!.chosen[0]!.sec;
    expect(chosen[0]!.sec).toBeCloseTo(one(8, 4) + one(5, 6), 6);
  });
});

describe('deburring after machining', () => {
  const g = {
    features: [
      { id: 'h', feature_type: 'SimpleHole', variant: 'through', occurrences: [
        { face_ids: [5], source_face_stable_ids: ['h5'], diameter_mm: 6, depth_mm: 10 },
      ] },
      { id: 'e', feature_type: 'SharpEdge', variant: 'default', occurrences: [
        { face_ids: [5, 0], source_face_stable_ids: ['h5', 'p0'], length_mm: 18.85 },   // hole entry edge
        { face_ids: [5, 1], source_face_stable_ids: ['h5', 'p1'], length_mm: 18.85 },   // hole exit edge
        { face_ids: [0, 1], source_face_stable_ids: ['p0', 'p1'], length_mm: 40 },      // part edge, not machined
      ] },
    ],
  };
  const ins = featureInstances(g);
  const n = evaluateMachiningNeed({
    primaryProcess: 'High Pressure Die Casting',
    features: resolveFeatureRequirements({ instances: ins, manual: [], policy: { mode: 'assume_achieved' }, callouts: [] }).instances,
    capability, iso, links,
    formability: ({ instance }) => (instance.featureType === 'SimpleHole' ? { formable: false, detail: 'not castable' } : null),
  });
  const deburrMachine = machine('manual_deburr', 'Bench C', 30);
  const ctx = { ...lookupContext, deburrParams: { linearSpeedMmPerSec: 10, dataFound: true } };

  it('deburrs only the sharp edges touching machined features', () => {
    const r = priceSecondaryMachining({ need: n, instances: ins, calculators, lookupContext: ctx, machineFor, batchSize: 100, costContext, deburr: { machine: deburrMachine, passes: 1 } });
    const line = r.lines.find((l) => l.process === 'Deburring')!;
    expect(line.machineName).toBe('Bench C');
    expect(line.featureBreakdown!.map((b) => b.name)).toEqual(['SimpleHole:1']);
    // 2 x 18.85 mm of hole edges (the 40 mm part edge excluded), timed by the Deburring calculator.
    const expected = runMachiningCalculator(calculators, 'Deburring', {
      'Burr Edge Length': { value: 2 * 18.85, source: 't' }, Passes: { value: 1, source: 't' },
      'Deburr Setups': { value: 0, source: 't' }, 'Handling Time': { value: 0, source: 't' },
      ...machiningLookupSeeds('Deburring', ctx, {})!.seeds,
    }).sec!;
    // The edges at the brush's speed, once: the part is handled for the machining this follows, so no handling of its own.
    expect(expected).toBeCloseTo(2 * 18.85 / 10, 6);
    expect(line.featureBreakdown![0]!.timeSec).toBeCloseTo(expected, 2);
    // The Deburring calculator's run is on the line: its edge length is the machined feature's.
    expect(line.calculatorId).toBeTruthy();
    expect(line.calculationTrace?.find((st) => st.fieldName === 'Burr Edge Length')?.value).toBeCloseTo(2 * 18.85, 2);
  });

  it('with the reference\'s passes not on file the line is a named gap', () => {
    const r = priceSecondaryMachining({ need: n, instances: ins, calculators, lookupContext: ctx, machineFor, batchSize: 100, costContext, deburr: { machine: deburrMachine } });
    expect(r.lines.find((l) => l.process === 'Deburring')).toBeUndefined();
    expect(r.warnings.join(' ')).toContain('Deburring after machining not fully priced');
  });
});

describe('bench work after machining', () => {
  const bench = machine('manual_bench_cell', 'Bench Cell D', 25);
  const steps = [
    { operation: 'Cleaning', sec: null, source: 'no cleaning time in memory/Machining variables' },
    { operation: 'Identing', sec: 45, source: 'variables defaultIdentingTime = 45 Time' },
  ];
  it('times each step on the bench cell; a step without a time is a named, unpriced line', () => {
    const r = priceSecondaryMachining({ need, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext, bench: { machine: bench, steps } });
    const ident = r.lines.find((l) => l.process === 'Identing')!;
    expect(ident.machineName).toBe('Bench Cell D');
    expect(ident.cycleTimeMin).toBeCloseTo(45 / 60, 3);
    const clean = r.lines.find((l) => l.process === 'Cleaning')!;
    expect(clean.totalCost).toBe(0);
    expect(clean.physicsGap).toBeDefined();
  });
  it('no machining, no bench work', () => {
    const none = { ...need, features: need.features.map((f) => ({ ...f, verdict: 'as_primary' as const })), machiningRequired: false };
    const r = priceSecondaryMachining({ need: none, instances: inst, calculators, lookupContext, machineFor, batchSize: 100, costContext, bench: { machine: bench, steps } });
    expect(r.lines).toEqual([]);
  });
});
