import { loadStockMachiningCalculatorSpec } from './calculators/stock-machining-calculator-spec';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';
import { fail, routeKit } from '../shared/calculators/route-kit';
import { STOCK_MACHINING_PROCESS_GROUP } from '../shared/core/part-family-process-group';
import {
  sawBundle,
  sawFit,
  sawHandlingRow,
  sawRateRow,
  type SawBundle,
  type SawStock,
} from '../stock/band-saw';
import { BAND_SAW_CUT_SOURCE } from '../stock/stock-research';

import type { ProcessLineCost, SourceRef } from '../../dto/cost-breakdown.dto';
import {
  calculationRef,
  inputStep,
  resultStep,
} from '../machining/calculators/machining-source-refs';
import { derivedSeed, seedStep } from '../shared/calculators/seed-refs';
import type { CostContext } from '../casting/casting-finishing';
import type { SandReference } from '../casting/sand/sand-reference';
import type {
  CalcSeed,
  ReferenceCalcRun,
  ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import type { StockReference } from '../stock/stock-reference';
import type { StockOption, StockPart } from '../stock/stock-selection';

export { STOCK_MACHINING_PROCESS_GROUP };
export const STOCK_MACHINING_DOMAIN = 'stock_machining';
export const STOCK_MACHINING_CLASS = {
  saw: 'band_saw',
  stock: 'stock_machining_material_stock',
} as const;
export const STOCK_MACHINING_CALC = {
  stock: 'Stock Machining - Material Stock',
  size: 'Stock Machining - Stock Size',
  bar: 'Stock Machining - Bar Stock',
  plate: 'Stock Machining - Plate Stock',
  saw: 'Stock Machining - Band Saw',
  scrap: 'Stock Machining - Scrap Credit',
} as const;

export type StockCutOff = 'saw' | 'parting';

export const BAR_FED_LATHE_CLASSES: ReadonlySet<string> = new Set([
  '2_axis_bar_feed_lathe_with_sub_spindle',
  '3_axis_bar_feed_lathe_with_sub_spindle',
]);

export function stockCutOffOf(machineClass: string): StockCutOff {
  return BAR_FED_LATHE_CLASSES.has(machineClass) ? 'parting' : 'saw';
}

export interface StockMachiningMaterial {
  name: string;
  cutCode: number | null;
  densityKgM3: number | null;
  pricePerKgUsd: number | null;
  priceSource: string;
  scrapCostPercent: number | null;
  record?: StockMaterialRecord | null;
}

export interface StockMaterialRecord {
  id: string;
  name: string;
  densityColumn: string | null;
}

const STOCK_DOMAIN = 'stock_machining';

export interface StockMachiningInput {
  ref: SandReference;
  stock: StockReference;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  saws: readonly SandMachine[];
  part: StockPart;
  option: StockOption;
  material: StockMachiningMaterial;
  cutOff: StockCutOff;
  sawCosted: boolean;
  remnant: { mm: number; source: string };
  scrapCredit: boolean;
  scrapRecovery: { percent: number; source: string };
  batchSize: number;
  costContext: CostContext;
  endFaceIds: readonly number[];
}

export interface StockMachiningQuote {
  lines: ProcessLineCost[];
  material: {
    costUsd: number | null;
    creditUsd: number;
    purchasedKg: number | null;
    pieceKg: number | null;
    partKg: number | null;
    run: ReferenceCalcRun | null;
    sizeRun: ReferenceCalcRun | null;
    creditRun: ReferenceCalcRun | null;
  };
  saw: {
    machine: string;
    bundle: SawBundle;
    cutAreaMm2: number;
    cuttingRateMm2Min: number;
    cutCodeFamily: string;
    cutS: number;
    feedS: number;
    loadPerPartS: number;
    unloadS: number;
    cycleS: number;
  } | null;
  missing: string[];
  warnings: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const isGap = (l: ProcessLineCost) => l.physicsGap != null;
const isPlate = (o: StockOption) => o.form === 'plate' || o.form === 'billet';

export function sawStockOf(option: StockOption): SawStock {
  return {
    widthMm: option.saw.widthMm,
    heightMm: option.saw.heightMm,
    diameterMm:
      option.form === 'round_bar' || option.form === 'round_tube' ? option.aMm : null,
    plate: isPlate(option),
  };
}

function sizeSeeds(inp: StockMachiningInput): Record<string, CalcSeed> {
  const { option, part, stock } = inp;
  const hex = option.form === 'hex_bar';
  const round = option.form === 'round_bar' || option.form === 'round_tube';
  const outside = hex
    ? (part.hexAcrossFlatsMm ?? part.roundOdMm)
    : round
      ? part.roundOdMm
      : Math.max(part.widthMm, part.heightMm);
  const rule = hex ? stock.hexAllowance : stock.allowance;
  const ruled = Math.min(
    rule.maxMm,
    Math.max(rule.minMm, (rule.percent / 100) * outside),
  );
  const set = Math.abs(option.allowancePerSideMm - ruled) > 1e-9;
  const variableSeed = (value: number, name: string): CalcSeed => ({
    value,
    source: `Stock Machining variable ${name}`,
    ref: { kind: 'variable', domain: STOCK_DOMAIN, name },
  });
  const guideSeed = (value: number, source: string, label: string): CalcSeed =>
    derivedSeed(value, source, label, [
      inputStep(
        'Stock on each side',
        'mm',
        option.allowancePerSideMm,
        'set in the Cost Guide',
      ),
      resultStep(label, null, value, source),
    ]);
  const outsideSource = hex
    ? "the part's width across flats (mm)"
    : round
      ? "the part's largest diameter (mm)"
      : "the larger side of the part's section (mm)";
  return {
    outside_size_mm: derivedSeed(outside, outsideSource, 'Outside size', [
      ...stockPartSteps(part),
      resultStep(
        'Outside Size',
        'mm',
        outside,
        hex
          ? '{Width across flats}'
          : round
            ? '{Round OD}'
            : 'max({Section width}, {Section height})',
      ),
    ]),
    allowance_percent: set
      ? guideSeed(0, 'set in the Cost Guide', 'Allowance Percent')
      : variableSeed(
          rule.percent,
          hex ? 'hexPercentStockAllowance' : 'percentStockAllowance',
        ),
    allowance_min_mm: set
      ? guideSeed(
          option.allowancePerSideMm,
          'the stock on each side set in the Cost Guide (mm)',
          'Least Allowance',
        )
      : variableSeed(rule.minMm, hex ? 'hexMinStockWidthAllowance' : 'minStockAllowance'),
    allowance_max_mm: set
      ? guideSeed(
          option.allowancePerSideMm,
          'the stock on each side set in the Cost Guide (mm)',
          'Most Allowance',
        )
      : variableSeed(rule.maxMm, 'maxStockAllowance'),
  };
}

function stockPartSteps(part: StockPart) {
  const how =
    part.source === 'measured'
      ? 'CAD: the stock envelope the cad-engine measured round the part'
      : "CAD: the part's bounding box (an analysis made before the stock envelope was measured)";
  return [
    inputStep('Length', 'mm', part.lengthMm, `${how}: its length along the stock`),
    inputStep(
      'Round OD',
      'mm',
      part.roundOdMm,
      `${how}: the smallest circle round it, seen along its length`,
    ),
    inputStep(
      'Section width',
      'mm',
      part.widthMm,
      `${how}: the smallest rectangle round it, its width`,
    ),
    inputStep('Section height', 'mm', part.heightMm, `${how}: that rectangle's height`),
    ...(part.hexAcrossFlatsMm != null
      ? [
          inputStep(
            'Width across flats',
            'mm',
            part.hexAcrossFlatsMm,
            `${how}: its hexagon`,
          ),
        ]
      : []),
  ];
}

function partingRingRef(
  inp: StockMachiningInput,
  option: StockOption,
): { ref?: SourceRef } {
  const rings = [...inp.stock.partingRings].sort((a, b) => a.diameterMm - b.diameterMm);
  const row =
    rings.find((r) => r.diameterMm >= (option.circumscribedMm ?? 0) - 1e-9) ??
    rings.at(-1);
  return row
    ? {
        ref: {
          kind: 'lookup',
          domain: STOCK_DOMAIN,
          table: 'tblPartingRingWidth',
          column: 'ringWidthMm',
          row: { diameterMm: row.diameterMm },
        },
      }
    : {};
}

export function buildStockMachiningQuote(inp: StockMachiningInput): StockMachiningQuote {
  const { ref, stock, option, part, material } = inp;
  const kit = routeKit({
    ref,
    spec: loadStockMachiningCalculatorSpec(),
    calculators: inp.calculators,
    machinesByClass: { [STOCK_MACHINING_CLASS.saw]: inp.saws },
    batchSize: inp.batchSize,
    costContext: inp.costContext,
    domain: STOCK_MACHINING_DOMAIN,
    domainLabel: 'Stock Machining',
    processGroup: STOCK_MACHINING_PROCESS_GROUP,
    processClass: {
      'Band Saw': STOCK_MACHINING_CLASS.saw,
      'Material Stock': STOCK_MACHINING_CLASS.stock,
    },
    partName: 'part',
  });
  const { seed } = kit;
  const missing: string[] = [];
  const warnings: string[] = [...option.notes];
  const density =
    material.densityKgM3 != null && material.densityKgM3 > 0
      ? material.densityKgM3
      : null;
  const price =
    material.pricePerKgUsd != null && material.pricePerKgUsd > 0
      ? material.pricePerKgUsd
      : null;
  if (density == null) missing.push(`${material.name}: its density`);
  if (price == null)
    missing.push(
      `${material.name}: a price per kg for ${option.form.replace('_', ' ')} stock`,
    );
  const kg = (volumeMm3: number) =>
    density != null ? (volumeMm3 * density) / 1e9 : null;

  const size = kit.run(STOCK_MACHINING_CALC.size, null, sizeSeeds(inp));
  const priceSeed = derivedSeed(
    price ?? 0,
    `${material.priceSource} (USD/kg)`,
    'Stock price',
    [
      inputStep(
        'Material',
        null,
        material.name,
        material.record ? `${material.name}: its Raw Materials record` : material.name,
        material.record
          ? {
              kind: 'material',
              materialId: material.record.id,
              materialName: material.record.name,
              column: 'name',
            }
          : undefined,
      ),
      inputStep(
        'Stock form',
        null,
        option.form.replace(/_/g, ' '),
        'the form the part is cut from',
      ),
      resultStep('Price per kg', 'USD/kg', price ?? 0, material.priceSource),
    ],
  );
  const densitySeed: CalcSeed = material.record?.densityColumn
    ? {
        value: density ?? 0,
        source: `${material.name}: density (kg/m³)`,
        ref: {
          kind: 'material',
          materialId: material.record.id,
          materialName: material.record.name,
          column: material.record.densityColumn,
        },
      }
    : derivedSeed(density ?? 0, `${material.name}: density (kg/m³)`, 'Density', [
        inputStep(
          'Density',
          'kg/m³',
          density ?? 'none',
          `${material.name}: density (no Raw Materials record matched)`,
        ),
        resultStep('Density', 'kg/m³', density ?? 0, 'as read'),
      ]);
  const sizeRef =
    'run' in size
      ? {
          kind: 'calculation' as const,
          name: STOCK_MACHINING_CALC.size,
          evidence: null,
          steps: size.run.trace,
        }
      : undefined;
  const stockSizeRef = option.snapped
    ? {
        kind: 'lookup' as const,
        domain: STOCK_DOMAIN,
        table: 'tblPreferredSizes',
        column: 'sizeMm',
        row: { sizeMm: option.aMm },
      }
    : undefined;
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
  const variableOrFact = (
    value: number,
    source: string,
    label: string,
    unit: string,
    variable: string | null,
    why: string,
  ): CalcSeed =>
    variable
      ? { value, source, ref: { kind: 'variable', domain: STOCK_DOMAIN, name: variable } }
      : fact(value, source, label, unit, why);
  const blankSteps = () => [
    ...stockPartSteps(part),
    inputStep(
      'Stock on each side',
      'mm',
      option.allowancePerSideMm,
      STOCK_MACHINING_CALC.size,
      sizeRef,
    ),
    inputStep(
      'Stock on each end',
      'mm',
      option.endAllowanceMm,
      STOCK_MACHINING_CALC.size,
      sizeRef,
    ),
  ];
  const dropoff = option.roughing;
  const milled = dropoff?.technique === 'perimeter_milling_dropoff';
  const standardPlate = (side: 'Length' | 'Width') =>
    option.stock.virtual
      ? 'a plate cut to the blank (it is larger than the standard plate)'
      : milled
        ? `the plate a mill takes: standardPlate${side}, within maxPlate${side}ForNestedMilledParts`
        : `Stock Machining variable standardPlate${side}`;
  const bought =
    density == null || price == null
      ? null
      : isPlate(option)
        ? kit.run(STOCK_MACHINING_CALC.plate, null, {
            blank_length_mm: derivedSeed(
              option.blank.lengthMm,
              dropoff
                ? `the rectangle round the ${milled ? "part's outline" : 'cut blank'}, its length (mm): what is nested`
                : "the part's length plus the stock on each end (mm)",
              'Blank length',
              [
                ...blankSteps(),
                resultStep(
                  'Blank Length',
                  'mm',
                  option.blank.lengthMm,
                  dropoff
                    ? `the rectangle round the ${milled ? "part's outline" : 'cut blank'}, its length`
                    : '{Length} + 2 * {Stock on each end}',
                ),
              ],
            ),
            blank_width_mm: derivedSeed(
              option.blank.widthMm ?? 0,
              dropoff
                ? `the rectangle round the ${milled ? "part's outline" : 'cut blank'}, its width (mm): what is nested`
                : "the part's width plus the stock on each side (mm)",
              'Blank width',
              [
                ...blankSteps(),
                resultStep(
                  'Blank Width',
                  'mm',
                  option.blank.widthMm ?? 0,
                  dropoff
                    ? `the rectangle round the ${milled ? "part's outline" : 'cut blank'}, its width`
                    : '{Section width} + 2 * {Stock on each side}',
                ),
              ],
            ),
            thickness_mm: derivedSeed(
              option.blank.thicknessMm ?? 0,
              option.snapped
                ? `the plate: ${option.sizeLabel}`
                : "the part's height plus the stock on each face (mm)",
              'Plate thickness',
              [
                ...blankSteps(),
                ...(option.snapped
                  ? [
                      inputStep(
                        'Plate',
                        'mm',
                        option.aMm,
                        `tblPreferredSizes: ${option.sizeLabel}`,
                        stockSizeRef,
                      ),
                    ]
                  : []),
                resultStep(
                  'Thickness',
                  'mm',
                  option.blank.thicknessMm ?? 0,
                  option.snapped
                    ? 'the preferred plate at least {Section height} + 2 * {Stock on each side}'
                    : '{Section height} + 2 * {Stock on each side}',
                ),
              ],
            ),
            plate_length_mm: variableOrFact(
              option.stock.lengthMm,
              standardPlate('Length'),
              'Plate Length',
              'mm',
              option.stock.virtual || milled ? null : 'standardPlateLength',
              standardPlate('Length'),
            ),
            plate_width_mm: variableOrFact(
              option.stock.widthMm ?? 0,
              standardPlate('Width'),
              'Plate Width',
              'mm',
              option.stock.virtual || milled ? null : 'standardPlateWidth',
              standardPlate('Width'),
            ),
            parts_per_plate: derivedSeed(
              option.stock.partsPerStock,
              !dropoff
                ? `the blanks of the grid, a ${stock.kerfMm} mm kerf apart (bandSawKerf)`
                : milled
                  ? `the outlines' rectangles in a grid, the ${dropoff.nest.gapMm} mm cutter's width between two parts and to the plate's edge`
                  : `the cut blanks' rectangles in a grid, ${dropoff.nest.gapMm} mm apart (tblPartSpacing, ${dropoff.process})`,
              'Parts per plate: the grid',
              [
                inputStep(
                  'Plate',
                  'mm',
                  `${option.stock.lengthMm} x ${option.stock.widthMm ?? 0}`,
                  standardPlate('Length'),
                ),
                inputStep(
                  'Blank',
                  'mm',
                  `${option.blank.lengthMm} x ${option.blank.widthMm ?? 0}`,
                  'the piece nested',
                ),
                !dropoff
                  ? inputStep(
                      'Kerf',
                      'mm',
                      stock.kerfMm,
                      'Stock Machining variable bandSawKerf',
                      { kind: 'variable', domain: STOCK_DOMAIN, name: 'bandSawKerf' },
                    )
                  : inputStep(
                      'Gap',
                      'mm',
                      dropoff.nest.gapMm,
                      milled
                        ? "the cutter's width"
                        : `tblPartSpacing, ${dropoff.process}`,
                    ),
                resultStep(
                  'Parts per Plate',
                  null,
                  option.stock.partsPerStock,
                  'the blanks the plate holds in a grid, the gap between them',
                ),
              ],
            ),
            density_kg_m3: densitySeed,
            price_per_kg: priceSeed,
          })
        : kit.run(STOCK_MACHINING_CALC.bar, null, {
            part_length_mm: derivedSeed(
              part.lengthMm,
              `the part's length along the stock (mm; ${part.source})`,
              'Part length',
              [
                ...stockPartSteps(part),
                resultStep('Part Length', 'mm', part.lengthMm, '{Length}'),
              ],
            ),
            end_allowance_mm: {
              value: option.endAllowanceMm,
              source: 'the stock faced off each end (mm)',
              ...(sizeRef ? { ref: sizeRef } : {}),
            },
            cut_width_mm:
              inp.cutOff === 'saw'
                ? {
                    value: option.cutWidthMm,
                    source: 'Stock Machining variable bandSawKerf (mm)',
                    ref: { kind: 'variable', domain: STOCK_DOMAIN, name: 'bandSawKerf' },
                  }
                : {
                    value: option.cutWidthMm,
                    source: `tblPartingRingWidth at the bar's Ø${r2(option.circumscribedMm ?? 0)} mm (a bar-fed lathe parts the piece off)`,
                    ...partingRingRef(inp, option),
                  },
            section_area_mm2: derivedSeed(
              option.sectionAreaMm2 ?? 0,
              `the section of the ${option.sizeLabel} (mm²)`,
              'Section area',
              [
                inputStep(
                  'Stock size',
                  'mm',
                  option.bMm != null ? `${option.aMm} x ${option.bMm}` : option.aMm,
                  option.snapped
                    ? `tblPreferredSizes: ${option.sizeLabel}`
                    : 'the section needed (not snapped)',
                  stockSizeRef,
                ),
                inputStep(
                  'Form',
                  null,
                  option.form.replace(/_/g, ' '),
                  'the stock the part is cut from',
                ),
                resultStep(
                  'Section Area',
                  'mm²',
                  option.sectionAreaMm2 ?? 0,
                  "the form's section at that size (round π/4 D², hex √3/2 AF², square and rectangular a x b)",
                ),
              ],
            ),
            bar_end_mm: /stockBarEndRemnant/.test(inp.remnant.source)
              ? {
                  value: inp.remnant.mm,
                  source: inp.remnant.source,
                  ref: {
                    kind: 'variable',
                    domain: STOCK_DOMAIN,
                    name: 'stockBarEndRemnant',
                  },
                }
              : fact(
                  inp.remnant.mm,
                  inp.remnant.source,
                  'Bar End',
                  'mm',
                  'the end of a bar that makes no part',
                ),
            density_kg_m3: densitySeed,
            price_per_kg: priceSeed,
          });
  if (bought && 'reasons' in bought) missing.push(...bought.reasons);
  const run = bought && 'run' in bought ? bought.run : null;
  const purchasedKg = kg(option.purchasedVolumeMm3);
  const partKg = kg(part.volumeMm3);

  let creditRun: ReferenceCalcRun | null = null;
  let creditUsd = 0;
  if (inp.scrapCredit && run && purchasedKg != null && partKg != null) {
    if (material.scrapCostPercent == null) {
      warnings.push(
        `The scrap credit is on, but memory lists no Scrap Cost Percent for ${material.name}: no credit is taken.`,
      );
    } else {
      const credit = kit.run(STOCK_MACHINING_CALC.scrap, null, {
        mass_per_part_kg: derivedSeed(
          purchasedKg,
          'the stock bought per part (kg)',
          'Stock bought per part',
          [
            inputStep('Material Cost run', 'kg', purchasedKg, 'the stock per part', {
              kind: 'calculation',
              name: isPlate(option)
                ? STOCK_MACHINING_CALC.plate
                : STOCK_MACHINING_CALC.bar,
              evidence: null,
              steps: run.trace,
            }),
            resultStep(
              'Mass per Part',
              'kg',
              purchasedKg,
              'the bought volume per part x the density',
            ),
          ],
        ),
        part_mass_kg: derivedSeed(partKg, 'the finished part (kg)', 'Finished part', [
          inputStep('Part volume', 'mm³', part.volumeMm3, "CAD: the part's volume"),
          seedStep('Density', 'kg/m³', densitySeed),
          resultStep('Part Mass', 'kg', partKg, '{Part volume} * {Density} / 1e9'),
        ]),
        price_per_kg: priceSeed,
        scrap_cost_percent: fact(
          material.scrapCostPercent,
          `${material.name}: Scrap Cost Percent (memory/Stock Maching materials)`,
          'Scrap Cost Percent',
          '%',
          "what the chips sell for, of the stock's price",
        ),
        scrap_recovery_percent: /scrapRecoveryPercent/.test(inp.scrapRecovery.source)
          ? {
              value: inp.scrapRecovery.percent,
              source: inp.scrapRecovery.source,
              ref: {
                kind: 'variable',
                domain: STOCK_DOMAIN,
                name: 'scrapRecoveryPercent',
              },
            }
          : fact(
              inp.scrapRecovery.percent,
              inp.scrapRecovery.source,
              'Scrap Recovery',
              '%',
              'the whole scrap weight is credited',
            ),
      });
      if ('run' in credit) {
        creditRun = credit.run;
        creditUsd = Math.max(0, credit.sec);
      }
    }
  }

  const lines: ProcessLineCost[] = [];
  let saw: StockMachiningQuote['saw'] = null;
  if (inp.sawCosted && inp.cutOff === 'saw' && !dropoff) {
    const sawStock = sawStockOf(option);
    const plans = new Map<
      string,
      { bundle: SawBundle; rate: number; family: string; unloadS: number }
    >();
    const step = kit.step(
      'Band Saw',
      (m: SandMachine) => {
        const limits = {
          maxWidthMm: machineValue(m, 'max_stock_width_mm'),
          maxHeightMm: machineValue(m, 'max_stock_height_mm'),
          maxDiameterMm: machineValue(m, 'max_stock_diameter_mm'),
        };
        const unfit = sawFit(sawStock, limits);
        if (unfit) return fail(unfit);
        if (density == null)
          return fail(
            `${material.name}: its density (the stock's weight sets the load and unload times)`,
          );
        const bundle = sawBundle(
          sawStock,
          limits,
          stock.maxBundle,
          inp.batchSize,
          option.stock.partsPerStock,
        );
        const rate = sawRateRow(
          ref.table('bandSawCutting'),
          material.cutCode,
          bundle.widthMm,
        );
        if ('why' in rate) return fail(`${rate.why}: ${material.name}`);
        const stockKg =
          (option.stock.lengthMm *
            (isPlate(option)
              ? (option.stock.widthMm ?? 0) * (option.blank.thicknessMm ?? 0)
              : (option.sectionAreaMm2 ?? 0)) *
            density) /
          1e9;
        const pieceKg = (option.blank.volumeMm3 * density) / 1e9;
        const load = sawHandlingRow(ref.table('bandSawHandling'), stockKg);
        const unload = sawHandlingRow(ref.table('bandSawHandling'), pieceKg);
        if (!load || !unload)
          return fail("bandSawHandling has no row for the stock's weight");
        plans.set(m.id, {
          bundle,
          rate: Number(rate.row['Cutting Rate (mm^2 / min)']),
          family: rate.family,
          unloadS: Number(unload['Unload Time (s)']),
        });
        const variable = (name: string): SourceRef => ({
          kind: 'variable',
          domain: STOCK_DOMAIN,
          name,
        });
        const sawRef = (column: string): SourceRef => ({
          kind: 'machine',
          machineId: m.id,
          machineName: m.name,
          column,
        });
        const sizeRef: SourceRef | undefined = option.snapped
          ? {
              kind: 'lookup',
              domain: STOCK_DOMAIN,
              table: 'tblPreferredSizes',
              column: 'sizeMm',
              row: { sizeMm: option.aMm },
            }
          : undefined;
        const stockStep = inputStep(
          'Stock',
          null,
          option.sizeLabel,
          option.snapped
            ? 'The stock chosen for the part: a preferred size (tblPreferredSizes)'
            : 'The stock chosen for the part',
          sizeRef,
        );
        return kit.timed(
          'Band Saw',
          m,
          {
            cut_area_mm2: {
              ...seed(
                option.saw.cutAreaMm2,
                isPlate(option)
                  ? "the blank's two cut edges through the plate (mm²)"
                  : `the section of the ${option.sizeLabel} (mm²)`,
              ),
              ref: calculationRef('Cut Area', [
                stockStep,
                resultStep(
                  'Cut Area',
                  'mm²',
                  option.saw.cutAreaMm2,
                  isPlate(option)
                    ? "The blank's two cut edges x the plate's thickness"
                    : "The stock's cross-section",
                ),
              ]),
            },
            feed_length_mm: {
              ...seed(
                option.blank.lengthMm + option.cutWidthMm,
                `the ${r2(option.blank.lengthMm)} mm piece and the ${option.cutWidthMm} mm kerf`,
              ),
              ref: calculationRef('Feed Length', [
                inputStep(
                  'Piece length',
                  'mm',
                  option.blank.lengthMm,
                  "The part's length along the stock plus the stock faced off each end",
                ),
                inputStep(
                  'Kerf',
                  'mm',
                  option.cutWidthMm,
                  'Stock Machining variable bandSawKerf',
                  variable('bandSawKerf'),
                ),
                resultStep(
                  'Feed Length',
                  'mm',
                  option.blank.lengthMm + option.cutWidthMm,
                  'Piece length + Kerf',
                ),
              ]),
            },
            bars_per_bundle: {
              ...seed(bundle.bars, bundle.basis),
              ref: calculationRef('Bars per Bundle', [
                inputStep(
                  'Bars the vise holds',
                  null,
                  bundle.fits,
                  `Side by side across the saw's stock width, stacked up to its stock height (${m.name})`,
                  sawRef('max_stock_width_mm'),
                ),
                inputStep(
                  'Most bars a bundle',
                  null,
                  stock.maxBundle,
                  'Stock Machining variable maxPartsPerBundleBandSaw',
                  variable('maxPartsPerBundleBandSaw'),
                ),
                inputStep('Batch size', null, inp.batchSize, "The part's batch", {
                  kind: 'costingInput',
                  field: 'batchSize',
                }),
                inputStep(
                  'Bars the batch needs',
                  null,
                  bundle.barsForBatch,
                  'The batch over the pieces one bar makes, rounded up',
                ),
                resultStep(
                  'Bars per Bundle',
                  null,
                  bundle.bars,
                  'The least of what the vise holds, the most a bundle, and the bars the batch needs',
                ),
              ]),
            },
            parts_per_stock: {
              ...seed(
                option.stock.partsPerStock,
                isPlate(option)
                  ? 'the blanks one plate makes'
                  : 'the pieces one bar makes',
              ),
              ref: calculationRef('Parts per Stock', [
                stockStep,
                inputStep(
                  isPlate(option) ? 'Plate length' : 'Bar length',
                  'mm',
                  option.stock.lengthMm,
                  isPlate(option)
                    ? 'Stock Machining variable standardPlateLength'
                    : 'Stock Machining variable standardStockLength',
                  variable(
                    isPlate(option) ? 'standardPlateLength' : 'standardStockLength',
                  ),
                ),
                inputStep(
                  'Piece and kerf',
                  'mm',
                  option.blank.lengthMm + option.cutWidthMm,
                  'The piece and the kerf between two pieces',
                ),
                resultStep(
                  'Parts per Stock',
                  null,
                  option.stock.partsPerStock,
                  isPlate(option)
                    ? "The blanks the plate's grid holds"
                    : 'The pieces the bar makes, less its end remnant',
                ),
              ]),
            },
          },
          {
            'bandSawCutting.Cutting Rate (mm^2 / min)': kit.lookupSeed(
              'bandSawCutting',
              rate.row,
              'Cutting Rate (mm^2 / min)',
              ['Material Cut Code Family', 'Material Type', 'Material Width (mm)'],
            ),
            'bandSawHandling.Load Time (s)': kit.lookupSeed(
              'bandSawHandling',
              load,
              'Load Time (s)',
              ['Weight (kg)'],
            ),
            'bandSawHandling.Unload Time (s)': kit.lookupSeed(
              'bandSawHandling',
              unload,
              'Unload Time (s)',
              ['Weight (kg)'],
            ),
          },
          { notes: [BAND_SAW_CUT_SOURCE] },
        );
      },
      [
        'The stock fits its width, height and diameter',
        'bandSawCutting lists the material at the width in the cut',
        'Cheapest per part with its bundle',
      ],
    );
    warnings.push(...step.warnings);
    const result = (name: string) => step.outcome?.run.outputs[name] ?? 0;
    const plan = step.machine ? plans.get(step.machine.id) : undefined;
    if (!isGap(step.line) && step.machine && step.outcome && plan) {
      saw = {
        machine: step.machine.name,
        bundle: plan.bundle,
        cutAreaMm2: option.saw.cutAreaMm2,
        cuttingRateMm2Min: plan.rate,
        cutCodeFamily: plan.family,
        cutS: result('Cut Time'),
        feedS: result('Feed Time'),
        loadPerPartS: result('Load per Part'),
        unloadS: plan.unloadS,
        cycleS: step.outcome.sec,
      };
    }
    lines.push({
      ...step.line,
      featureBreakdown: [
        {
          name: 'Band Saw // StockTrim',
          timeSec: r2(step.outcome?.sec ?? 0),
          featureType: 'StockTrim',
          count: 1,
          ...(inp.endFaceIds.length ? { faceIds: [...inp.endFaceIds] } : {}),
        },
      ],
    });
  }

  return {
    lines,
    material: {
      costUsd:
        run && bought && 'sec' in bought ? Math.max(0, bought.sec - creditUsd) : null,
      creditUsd,
      purchasedKg,
      pieceKg: kg(option.blank.volumeMm3),
      partKg,
      run,
      sizeRun: 'run' in size ? size.run : null,
      creditRun,
    },
    saw,
    missing,
    warnings,
  };
}
