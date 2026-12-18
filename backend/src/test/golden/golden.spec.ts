import * as fs from 'fs';
import * as path from 'path';

import {
  forgingCalculatorsByName,
  loadForgingCalculatorSpec,
} from '../../modules/bom-items/costing/forging/calculators/forging-calculator-spec';
import { buildForgingCostSummary } from '../../modules/bom-items/costing/forging/forging-cost-summary';
import {
  buildForgingRoutes,
  chooseForgingRoute,
  type ForgingPart,
  type ForgingRouteInput,
} from '../../modules/bom-items/costing/forging/forging-route';
import { specAsCalculators } from '../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import {
  computeMillingCostSummary,
  computeTurningCostSummary,
  type MachineClassId,
  type MachiningCostInput,
} from '../../modules/bom-items/costing/machining/process/cost-machining-engine';
import {
  computeCostSummary,
  type CostEngineInput,
} from '../../modules/bom-items/costing/shared/core/cost-engine';
import {
  allForgingMachines,
  forgingMaterial,
  realForgingReference,
} from '../modules/bom-items/costing/forging/forging-test-data';
import {
  realCapabilityRules,
  realGroovingTable,
  realPartoffTable,
} from '../modules/bom-items/costing/machining/real-reference-tables';
import { workbookFixture } from '../modules/bom-items/costing/machining/workbook-fixture';

interface MachiningCase {
  operation: 'milling' | 'turning';
  machineClass: string;
  part: Omit<
    MachiningCostInput,
    | 'machiningCalculators'
    | 'capabilityRules'
    | 'workbook'
    | 'partoffTable'
    | 'groovingTable'
  >;
}

interface ForgingCase {
  material: string;
  part: ForgingPart;
  scenario: ForgingRouteInput['scenario'];
  toolShopMachiningUsdPerHr: number;
  materialCostPerKg: number;
}

const NO_FINISHING_COSTS = {
  qairPerHr: 0,
  inspTimeMin: 0,
  samplingRate: 0,
  yieldPct: 1,
  netMatCost: 0,
  netWeightKg: 0,
  scrapPricePerKg: 0,
};

function machining(input: MachiningCase): unknown {
  const full: MachiningCostInput = {
    ...input.part,
    machiningCalculators: specAsCalculators(),
    capabilityRules: realCapabilityRules(),
    workbook: workbookFixture(),
    partoffTable: realPartoffTable(),
    groovingTable: realGroovingTable(),
  };
  const price =
    input.operation === 'turning' ? computeTurningCostSummary : computeMillingCostSummary;
  return price(full, input.machineClass as MachineClassId);
}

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

const caseNames = fs
  .readdirSync(CASES_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -'.json'.length))
  .sort();
const readCase = (name: string): GoldenCase =>
  JSON.parse(fs.readFileSync(path.join(CASES_DIR, `${name}.json`), 'utf8')) as GoldenCase;
const serialise = (output: unknown): string => `${JSON.stringify(output, null, 2)}\n`;

function run(golden: GoldenCase): string {
  const engine = ENGINES[golden.engine];
  if (!engine)
    throw new Error(
      `Unknown engine "${golden.engine}"; add it to ENGINES in golden.spec.ts`,
    );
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
    if (!fs.existsSync(file))
      throw new Error(
        `No snapshot for case "${name}": run with GOLDEN_UPDATE=1 and commit it`,
      );
    expect(actual).toBe(fs.readFileSync(file, 'utf8'));
  });

  it('is deterministic: the same input twice gives the same bytes', () => {
    for (const name of caseNames) expect(run(readCase(name))).toBe(run(readCase(name)));
  });

  it('has no snapshot without a case (a deleted case must take its snapshot with it)', () => {
    const snapshots = fs
      .readdirSync(SNAPSHOTS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
    expect(snapshots).toEqual(UPDATE ? snapshots : caseNames);
  });

  it('notices a one-cent change in an input', () => {
    const golden = readCase('sheet-metal-plain-bracket');
    const nudged = {
      ...golden,
      input: {
        ...golden.input,
        materialCostPerKg: (golden.input.materialCostPerKg as number) + 0.01,
      },
    };
    expect(run(nudged)).not.toBe(run(golden));
  });
});
