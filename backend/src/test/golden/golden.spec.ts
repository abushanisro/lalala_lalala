// Costing golden snapshots (plan P0-21). Costing outputs must stay byte-identical unless a change to them is intended, reviewed and
// recorded. Each file in cases/ names an engine and its input; the engine's output, serialised as JSON, must equal the committed file
// in __snapshots__/ byte for byte. Nothing is rounded or normalised: a one-cent difference anywhere fails.
//
// An intended change to costing output: GOLDEN_UPDATE=1 npx jest src/test/golden, then review and commit the snapshot diff with it.
import * as fs from 'fs';
import * as path from 'path';

import { forgingCalculatorsByName, loadForgingCalculatorSpec } from '../../modules/bom-items/costing/forging/calculators/forging-calculator-spec';
import { buildForgingCostSummary } from '../../modules/bom-items/costing/forging/forging-cost-summary';
import { buildForgingRoutes, chooseForgingRoute, type ForgingPart, type ForgingRouteInput } from '../../modules/bom-items/costing/forging/forging-route';
import { specAsCalculators } from '../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { computeMillingCostSummary, computeTurningCostSummary, type MachineClassId, type MachiningCostInput } from '../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { computeCostSummary, type CostEngineInput } from '../../modules/bom-items/costing/shared/core/cost-engine';
import { allForgingMachines, forgingMaterial, realForgingReference } from '../modules/bom-items/costing/forging/forging-test-data';
import { realCapabilityRules, realGroovingTable, realPartoffTable } from '../modules/bom-items/costing/machining/real-reference-tables';
import { workbookFixture } from '../modules/bom-items/costing/machining/workbook-fixture';

/**
 * A machined part and the machine rates it is priced at. The reference data the engine needs beside them is the repository's own
 * (the machining calculators, the capability rules, the workbook's cutting tables and the part-off and grooving inserts), read here and not written into a case: a
 * change to that reference data is a change of the costs, and must show as a snapshot difference.
 */
interface MachiningCase {
  operation: 'milling' | 'turning';
  machineClass: string;
  part: Omit<MachiningCostInput, 'machiningCalculators' | 'capabilityRules' | 'workbook' | 'partoffTable' | 'groovingTable'>;
}

/** A forged part, its material by the name the forging reference uses, and the batch. The routes, machines and dies are the reference's. */
interface ForgingCase {
  material: string;
  part: ForgingPart;
  scenario: ForgingRouteInput['scenario'];
  toolShopMachiningUsdPerHr: number;
  materialCostPerKg: number;
}

const NO_FINISHING_COSTS = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };

function machining(input: MachiningCase): unknown {
  const full: MachiningCostInput = {
    ...input.part,
    machiningCalculators: specAsCalculators(),
    capabilityRules: realCapabilityRules(),
    workbook: workbookFixture(),
    partoffTable: realPartoffTable(),
    groovingTable: realGroovingTable(),
  };
  const price = input.operation === 'turning' ? computeTurningCostSummary : computeMillingCostSummary;
  return price(full, input.machineClass as MachineClassId);
}

/** The same three steps the forging service takes: every route, the one to quote, the summary. In US dollars, as the reference is. */
function forging(input: ForgingCase): unknown {
  const { routes, gaps, missing } = buildForgingRoutes({
    ref: realForgingReference(),
    spec: loadForgingCalculatorSpec(),
    calculators: forgingCalculatorsByName(),
    material: forgingMaterial(input.material),
    part: input.part,
    machinesByClass: allForgingMachines(),
    toolShopMachiningUsdPerHr: input.toolShopMachiningUsdPerHr,
    scenario: input.scenario,
    costContext: NO_FINISHING_COSTS,
  });
  const { route, note } = chooseForgingRoute(routes, gaps, input.scenario.route);
  return buildForgingCostSummary({
    forging: { route, routes, gaps, note, missing, warnings: [] },
    materialGrade: input.material,
    materialCostPerKg: input.materialCostPerKg,
    materialSource: 'db',
    batchSize: input.scenario.batchSize,
    warnings: [],
    ratesSource: 'mhr_database',
  });
}

const ENGINES: Record<string, (input: never) => unknown> = {
  computeCostSummary: (input: CostEngineInput) => computeCostSummary(input),
  machining,
  forging,
};

interface GoldenCase {
  engine: string;
  description: string;
  input: Record<string, unknown>;
}

const CASES_DIR = path.join(__dirname, 'cases');
const SNAPSHOTS_DIR = path.join(__dirname, '__snapshots__');
const UPDATE = process.env.GOLDEN_UPDATE === '1';

const caseNames = fs.readdirSync(CASES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
const readCase = (name: string): GoldenCase => JSON.parse(fs.readFileSync(path.join(CASES_DIR, `${name}.json`), 'utf8')) as GoldenCase;
const serialise = (output: unknown): string => `${JSON.stringify(output, null, 2)}\n`;

function run(golden: GoldenCase): string {
  const engine = ENGINES[golden.engine];
  if (!engine) throw new Error(`Unknown engine "${golden.engine}"; add it to ENGINES in golden.spec.ts`);
  // A fresh copy each time, so an engine that mutated its input could not change what the next run sees.
  return serialise(engine(structuredClone(golden.input) as never));
}

describe('costing golden snapshots', () => {
  it('has cases', () => {
    expect(caseNames.length).toBeGreaterThan(0);
  });

  it.each(caseNames)('%s matches its snapshot byte for byte', (name) => {
    const actual = run(readCase(name));
    const file = path.join(SNAPSHOTS_DIR, `${name}.json`);
    if (UPDATE) {
      fs.writeFileSync(file, actual);
      return;
    }
    if (!fs.existsSync(file)) throw new Error(`No snapshot for case "${name}": run with GOLDEN_UPDATE=1 and commit it`);
    expect(actual).toBe(fs.readFileSync(file, 'utf8'));
  });

  it('is deterministic: the same input twice gives the same bytes', () => {
    for (const name of caseNames) expect(run(readCase(name))).toBe(run(readCase(name)));
  });

  it('has no snapshot without a case (a deleted case must take its snapshot with it)', () => {
    const snapshots = fs.readdirSync(SNAPSHOTS_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
    expect(snapshots).toEqual(UPDATE ? snapshots : caseNames);
  });

  it('notices a one-cent change in an input', () => {
    const golden = readCase('sheet-metal-plain-bracket');
    const nudged = { ...golden, input: { ...golden.input, materialCostPerKg: (golden.input.materialCostPerKg as number) + 0.01 } };
    expect(run(nudged)).not.toBe(run(golden));
  });
});
