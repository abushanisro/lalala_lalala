import {
  KEYWAY_MILLING,
  cutterRunSeeds,
  finishingTableSeed,
  type MillingFinishingRow,
  type OperationLine,
} from '../machining/operation/operation-sequencer';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalculatorDef,
  type ReferenceCalculators,
} from '../shared/calculators/reference-calculator';

import type { MaterialClass } from '../machining/process/cost-machining-engine';

export const PERIMETER_MILLING = 'Perimeter Milling';
export const PERIMETER_FEATURE = 'Perimeter';
export const PERIMETER_CUT_CALC = 'Stock Machining - Perimeter Cut';

export interface SlottingRule {
  depthRatio: number;
}

const NO_MILL_YET: CalcSeed = {
  value: 1e12,
  source:
    'No mill yet: the drop-off techniques are compared with no spindle limit; the mill line times the cut on its own spindle',
};

const stated = (
  def: ReferenceCalculatorDef | undefined,
  field: string,
): number | null => {
  const value = Number(def?.fields.find((f) => f.field_name === field)?.default_value);
  return Number.isFinite(value) && value > 0 ? value : null;
};

export function slottingRuleOf(
  machiningCalculators: ReferenceCalculators | null | undefined,
): SlottingRule | null {
  const depthRatio = stated(
    machiningCalculators?.[KEYWAY_MILLING],
    'Slotting Depth Ratio',
  );
  return depthRatio != null ? { depthRatio } : null;
}

export interface PerimeterCutter {
  matClass: MaterialClass;
  finishing: MillingFinishingRow | null;
  machinabilityFactor: number;
  slotting: SlottingRule | null;
  sequenced: boolean;
}

export function perimeterCutterMissing(
  cutter: PerimeterCutter,
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>,
): string | null {
  if (!cutter.finishing)
    return `tblMillingFinishing lists no cutter for ${cutter.matClass}: the perimeter cut has no cutter to be sized and timed by`;
  if (!cutter.slotting)
    return 'the slotting rule of the cut is not in the database (Machining - Obround Slot Milling, migration 1118)';
  if (!(PERIMETER_CUT_CALC in calculators))
    return `the calculator of the cut is not in the database (${PERIMETER_CUT_CALC}, migration 1119)`;
  if (!cutter.sequenced)
    return "the part's analysis holds no feature graph, so its milling operations are not sequenced: the next analysis builds it, and it starts by itself";
  return null;
}

export function perimeterCutOperation(input: {
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  outlinePerimeterMm: number;
  plateThicknessMm: number;
  finishing: MillingFinishingRow;
  matClass: MaterialClass;
  machinabilityFactor: number;
  slotting: SlottingRule;
}): OperationLine {
  const seeds: Record<string, CalcSeed> = {
    'Outline Perimeter': {
      value: input.outlinePerimeterMm,
      source:
        "CAD: the length of the part's outline seen through the plate (the analysis's plate outline)",
    },
    'Plate Thickness': {
      value: input.plateThicknessMm,
      source: "Stock Machining stock: the plate's thickness (tblPreferredSizes)",
    },
    'Cutter Diameter': finishingTableSeed(
      input.matClass,
      input.finishing.toolDiameterMm,
      'ToolDiameterMm',
    ),
    ...cutterRunSeeds(input.finishing, input.matClass, input.machinabilityFactor),
    'Slotting Depth Ratio': {
      value: input.slotting.depthRatio,
      source:
        "Machining - Obround Slot Milling: Slotting Depth Ratio (the stored calculator's value)",
    },
  };
  const run = runReferenceCalculator(input.calculators, PERIMETER_CUT_CALC, {
    ...seeds,
    'Max Spindle Speed': NO_MILL_YET,
  });
  return {
    name: PERIMETER_MILLING,
    timeSec: run.sec ?? 0,
    trace: run.trace,
    source: 'stock',
    cadFeatureType: PERIMETER_FEATURE,
    count: 1,
    plan: [{ operation: PERIMETER_CUT_CALC, seeds, calculators: input.calculators }],
    ...(run.calculatorId
      ? {
          calculator: {
            id: run.calculatorId,
            version: run.calculatorVersion,
            lookups: run.lookups,
          },
        }
      : {}),
    ...(run.missing.length > 0 ? { missing: run.missing.join('; ') } : {}),
  };
}
