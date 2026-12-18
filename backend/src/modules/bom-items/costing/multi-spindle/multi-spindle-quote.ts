import { BAR_REMNANT_MM, BAR_REMNANT_SOURCE } from './multi-spindle-research';
import {
  MULTI_SPINDLE_CALC,
  MULTI_SPINDLE_MACHINE_CLASS,
  MULTI_SPINDLE_PROCESS_GROUP,
  buildMultiSpindleRoutes,
  chooseMultiSpindleRoute,
  keyName,
  type MultiSpindleRoute,
  type SplitRules,
} from './multi-spindle-route';
import {
  multiSpindleWork,
  type HoleGroupWork,
  type ThreadGroupWork,
} from './multi-spindle-work';
import { gap, type CostContext } from '../casting/casting-finishing';
import { lineToLocal } from '../casting/sand/sand-cost';
import { seedsFor, type SeedProvider } from '../casting/sand/sand-seeds';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import { derivedSeed, inputStep, resultStep } from '../shared/calculators/seed-refs';

import type { SelectedBar } from './multi-spindle-stock';
import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { SandMachine } from '../casting/sand/sand-machines';
import type { SandReference } from '../casting/sand/sand-reference';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';

export interface MultiSpindleMaterial {
  id: string | null;
  name: string;
  densityKgM3: number | null;
  pricePerKgUsd: number | null;
  priceSource: string;
}

export interface MultiSpindlePart {
  lengthMm: number;
  volumeMm3: number;
}

export interface MultiSpindleStock {
  run: ReferenceCalcRun | null;
  partsPerBar: number | null;
  massPerPartKg: number | null;
  partKg: number | null;
  pricePerKgUsd: number | null;
  cost: number | null;
  missing: string | null;
}

export interface MultiSpindleRouteQuote extends Omit<MultiSpindleRoute, 'line'> {
  lines: ProcessLineCost[];
  total: number;
}

export interface MultiSpindleQuote {
  stock: MultiSpindleStock;
  routes: MultiSpindleRouteQuote[];
  route: MultiSpindleRouteQuote | null;
  complete: boolean;
  warnings: string[];
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export function barStock(input: {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  bar: SelectedBar;
  part: Pick<MultiSpindlePart, 'lengthMm' | 'volumeMm3'>;
  material: MultiSpindleMaterial;
}): { run: ReferenceCalcRun | null; missing: string | null } {
  const calc = input.spec.calculators.find((c) => c.name === MULTI_SPINDLE_CALC.stock);
  if (!calc)
    return {
      run: null,
      missing: `${MULTI_SPINDLE_CALC.stock} is not in the calculator spec`,
    };
  const { bar, material } = input;
  const DOMAIN = 'multi_spindle';
  const fact = (
    value: number,
    source: string,
    label: string,
    unit: string | null,
    why: string,
  ): CalcSeed =>
    derivedSeed(value, source, label, [
      inputStep(label, unit, value, source),
      resultStep(label, unit, value, why),
    ]);
  const materialRef = (column: string) =>
    material.id
      ? {
          kind: 'material' as const,
          materialId: material.id,
          materialName: material.name,
          column,
        }
      : undefined;
  const engine: Record<string, CalcSeed | null> = {
    part_length_mm: fact(
      input.part.lengthMm,
      "CAD: the part's length along its turning axis",
      'Part Length',
      'mm',
      'as measured',
    ),
    bar_section_area_mm2: derivedSeed(
      bar.sectionAreaMm2,
      `${bar.sizeLabel}: its cross-section`,
      'Bar section',
      [
        inputStep(
          'Bar size',
          'mm',
          bar.sizeMm,
          bar.snapped
            ? `tblPreferredSizes: ${bar.sizeLabel}, the first preferred size at least the ${round(bar.requiredMm, 3)} mm needed`
            : 'the size needed (not snapped)',
          bar.snapped
            ? {
                kind: 'lookup',
                domain: DOMAIN,
                table: 'tblPreferredSizes',
                column: 'sizeMm',
                row: { sizeMm: bar.sizeMm },
              }
            : undefined,
        ),
        inputStep('Form', null, bar.form, 'the bar the part is turned from'),
        resultStep(
          'Bar Section Area',
          'mm²',
          bar.sectionAreaMm2,
          bar.form === 'hex'
            ? '√3/2 x {Bar size}²'
            : bar.form === 'square'
              ? '{Bar size}²'
              : 'π/4 x {Bar size}²',
        ),
      ],
    ),
    bar_remnant_mm: fact(
      BAR_REMNANT_MM,
      BAR_REMNANT_SOURCE,
      'Bar Remnant',
      'mm',
      'the bar end the feeder cannot use',
    ),
    price_per_kg:
      material.pricePerKgUsd != null
        ? derivedSeed(material.pricePerKgUsd, material.priceSource, 'Bar price', [
            inputStep(
              'Material',
              null,
              material.name,
              material.priceSource,
              materialRef('name'),
            ),
            resultStep(
              'Price per kg',
              'USD/kg',
              material.pricePerKgUsd,
              "the bar's price at the location",
            ),
          ])
        : null,
  };
  const variable: SeedProvider = (name) => {
    const value = input.ref.number(name);
    return value == null
      ? null
      : {
          value,
          source: `Multi-Spindle variable ${name}${input.ref.unit(name) ? ` (${input.ref.unit(name)})` : ''}`,
          ref: { kind: 'variable', domain: DOMAIN, name },
        };
  };
  const rings = input.ref
    .table('tblPartingRingWidth')
    .map((r) => Number(r['diameterMm']))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const ringRow = rings.find((d) => d >= bar.circumscribedMm - 1e-9) ?? rings.at(-1);
  const { seeds, missing } = seedsFor(calc, {
    engine: (source) => engine[keyName(source)] ?? null,
    variable,
    lookup: (source) =>
      source === 'tblPartingRingWidth.ringWidthMm'
        ? {
            value: bar.partingWidthMm,
            source: `tblPartingRingWidth: the parting tool for a bar up to Ø${round(bar.circumscribedMm, 1)} mm across its corners`,
            ...(ringRow != null
              ? {
                  ref: {
                    kind: 'lookup' as const,
                    domain: DOMAIN,
                    table: 'tblPartingRingWidth',
                    column: 'ringWidthMm',
                    row: { diameterMm: ringRow },
                  },
                }
              : {}),
          }
        : null,
    material: (column) =>
      column === 'density_kg_m3' && material.densityKgM3 != null
        ? {
            value: material.densityKgM3,
            source: `${material.name}: density_kg_m3`,
            ...(material.id
              ? {
                  ref: {
                    kind: 'material' as const,
                    materialId: material.id,
                    materialName: material.name,
                    column,
                  },
                }
              : {}),
          }
        : null,
  });
  if (missing.length)
    return { run: null, missing: `${MULTI_SPINDLE_CALC.stock}: ${missing.join(', ')}` };
  const run = runReferenceCalculator(
    input.calculators,
    MULTI_SPINDLE_CALC.stock,
    seeds,
    'Material Cost',
  );
  return run.value == null
    ? { run: null, missing: run.missing.join('; ') }
    : { run, missing: null };
}

export interface MultiSpindleEngine {
  lines: readonly ProcessLineCost[];
  liveMilling: readonly string[];
  holes: readonly HoleGroupWork[];
  threads: readonly ThreadGroupWork[];
  turned: readonly { diameterMm: number; lengthMm: number }[];
}

export function quoteMultiSpindle(input: {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  machines: readonly SandMachine[];
  rules: SplitRules;
  bar: SelectedBar;
  part: MultiSpindlePart;
  material: MultiSpindleMaterial;
  engineFor: (m: SandMachine | null) => MultiSpindleEngine;
  chosen: string | null;
  batchSize: number;
  costContext: CostContext;
  usdToLocal: number;
}): MultiSpindleQuote {
  const { bar, part } = input;
  const material = barStock(input);
  const outputs = material.run?.outputs ?? {};
  const partKg =
    input.material.densityKgM3 != null && part.volumeMm3 > 0
      ? (part.volumeMm3 / 1e9) * input.material.densityKgM3
      : null;
  const stock: MultiSpindleStock = {
    run: material.run,
    partsPerBar: outputs['Parts per Bar'] ?? null,
    massPerPartKg: outputs['Mass per Part'] ?? null,
    partKg,
    pricePerKgUsd: input.material.pricePerKgUsd,
    cost: material.run?.value != null ? material.run.value * input.usdToLocal : null,
    missing: material.missing,
  };

  const works = new Map<SandMachine | null, ReturnType<typeof multiSpindleWork>>();
  const workOf = (m: SandMachine | null) => {
    const held = works.get(m);
    if (held) return held;
    const engine = input.engineFor(m);
    const work = multiSpindleWork({
      lines: engine.lines,
      liveMilling: engine.liveMilling,
      holes: engine.holes,
      threads: engine.threads,
      partLengthMm: part.lengthMm,
      partVolumeMm3: part.volumeMm3,
      turned: engine.turned,
      barSectionAreaMm2: bar.sectionAreaMm2,
      stockLengthMm: part.lengthMm + bar.facingStockMm,
    });
    works.set(m, work);
    return work;
  };
  const built = buildMultiSpindleRoutes({
    ref: input.ref,
    spec: input.spec,
    calculators: input.calculators,
    machines: input.machines,
    rules: input.rules,
    workFor: (m) => ({
      ops: workOf(m).ops,
      barCircumscribedMm: bar.circumscribedMm,
      lengthPerPartMm: bar.lengthPerPartMm,
    }),
    batchSize: input.batchSize,
    costContext: input.costContext,
  });
  const gapsOf = (m: SandMachine | null) => workOf(m).gaps;
  const routes: MultiSpindleRouteQuote[] = built.map(({ line, ...route }) => {
    const work = workOf(route.machine);
    const gapLines = work.gaps.map((g) =>
      gap(g.process, MULTI_SPINDLE_PROCESS_GROUP, MULTI_SPINDLE_MACHINE_CLASS, g.reason),
    );
    const lines = [lineToLocal(line, input.usdToLocal), ...gapLines, ...work.offMachine];
    return {
      ...route,
      lines,
      total: round(lines.reduce((s, l) => s + l.totalCost, 0) + (stock.cost ?? 0), 2),
    };
  });
  const quoted = chooseMultiSpindleRoute(routes, input.chosen, (r) => r.total);
  const gaps = gapsOf(quoted?.machine ?? null);
  const warnings = [
    ...(quoted?.warnings ?? []),
    ...(stock.missing
      ? [`The bar is not priced: ${stock.missing}. The total excludes it.`]
      : []),
    ...(gaps.length
      ? [
          `Not timed on the machine: ${gaps.map((g) => g.process).join(', ')}. The total excludes them.`,
        ]
      : []),
  ];
  return {
    stock,
    routes,
    route: quoted,
    complete: !!quoted?.complete && gaps.length === 0 && stock.cost != null,
    warnings,
  };
}
