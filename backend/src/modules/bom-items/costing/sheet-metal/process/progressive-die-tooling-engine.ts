import type { RouteDataGap } from '../../shared/core/engine-kernel';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';

export interface ToolingComponentCost {
  componentName: string;
  model: string | null;
  costUsd: number;
}

interface ProgressiveDieToolingInput {
  machineClass: 'progressive_die_press' | 'tandem_press';
  holeGroupCount: number;
  threadGroupCount: number;
  bendCount: number;
  extrudedFlangeCount: number;
  batchSize: number;
  annualVolume: number | null;
  productionLifeYears: number | null;
  componentCosts: readonly ToolingComponentCost[];
  markupPct: number | null;
  sgAndAPct: number | null;
  profitPct: number | null;
  buildHourVariables: {
    dbCncSetupHrs: number | null;
    dbMillingHrs: number | null;
    dbCncHrsPerPocket: number | null;
    dbMilledPocketsPerDieBlock: number | null;
    dbGrindingHrsPerDieBlock: number | null;
    dbDrillingHrsPerDieBlock: number | null;
    dbWireEdmSetupHrs: number | null;
    designHoursPct: number | null;
    assemblyHoursPct: number | null;
    debugHoursPct: number | null;
    reworkHoursPct: number | null;
    progDieAssemblyDial: number | null;
  };
}

interface ProgressiveDieToolingResult {
  items: Array<{
    componentName: string;
    model: string | null;
    qty: number;
    unitCostUsd: number;
    totalCostUsd: number;
  }>;
  bomSubtotalUsd: number;
  toolingCostUsd: number;
  toolingCostPerPartUsd: number | null;
  missingComponents: string[];
  estimatedToolBuildHours: number;
  warnings: string[];
}

function estimateStationCount(
  input: Pick<
    ProgressiveDieToolingInput,
    'bendCount' | 'threadGroupCount' | 'extrudedFlangeCount'
  >,
): number {
  return (
    1 +
    Math.max(0, input.bendCount) +
    Math.max(0, input.threadGroupCount) +
    (input.extrudedFlangeCount > 0 ? 1 : 0)
  );
}

export function estimateToolBuildHours(input: ProgressiveDieToolingInput): number {
  const v = input.buildHourVariables;
  const perDieBlockHrs =
    (v.dbCncSetupHrs ?? 0) +
    (v.dbMillingHrs ?? 0) +
    (v.dbCncHrsPerPocket ?? 0) * (v.dbMilledPocketsPerDieBlock ?? 0) +
    (v.dbGrindingHrsPerDieBlock ?? 0) +
    (v.dbDrillingHrsPerDieBlock ?? 0) +
    (v.dbWireEdmSetupHrs ?? 0);
  const stationCount = estimateStationCount(input);
  const fabHrs = perDieBlockHrs * stationCount;

  const assemblyDial =
    input.machineClass === 'progressive_die_press' ? (v.progDieAssemblyDial ?? 1) : 1;

  const designHrs = fabHrs * (v.designHoursPct ?? 0);
  const assemblyHrs = fabHrs * (v.assemblyHoursPct ?? 0) * assemblyDial;
  const debugHrs = fabHrs * (v.debugHoursPct ?? 0);
  const reworkHrs = fabHrs * (v.reworkHoursPct ?? 0);

  return fabHrs + designHrs + assemblyHrs + debugHrs + reworkHrs;
}

function findCost(
  catalog: readonly ToolingComponentCost[],
  componentName: string,
  model: string | null = null,
): number | null {
  const row = catalog.find((c) => c.componentName === componentName && c.model === model);
  return row ? row.costUsd : null;
}

const SCOPE_WARNING =
  'Progressive Die / Tandem Press tooling cost covers only the purchased-component BOM (punches, dies, ' +
  'guide pins, tapping units) plus markup/SG&A/profit — it does NOT include die-block/shoe raw material, ' +
  'machining, heat-treat, coating, or toolmaker design/build labor. No real die strip-layout data or toolroom ' +
  'labor rate exists on file to price those honestly; the true tooling investment is very likely higher than ' +
  'this figure.';

export function computeProgressiveDieToolingCost(
  input: ProgressiveDieToolingInput,
): ProgressiveDieToolingResult {
  const items: ProgressiveDieToolingResult['items'] = [];
  const missingComponents: string[] = [];

  const add = (componentName: string, model: string | null, qty: number) => {
    if (qty <= 0) return;
    const unitCostUsd = findCost(input.componentCosts, componentName, model);
    if (unitCostUsd === null) {
      missingComponents.push(model ? `${componentName} (${model})` : componentName);
      return;
    }
    items.push({
      componentName,
      model,
      qty,
      unitCostUsd,
      totalCostUsd: unitCostUsd * qty,
    });
  };

  add('guidePinAssy', 'small', 1);
  add('stripperGuidePinAssy', null, 1);
  add('stripperPinAssy', null, 1);

  add('piercePunchStandard', null, input.holeGroupCount);
  add('piercePunchRetainerStandard', null, input.holeGroupCount);
  add('dieButton', null, input.holeGroupCount);

  if (input.threadGroupCount > 0) {
    add('tappingUnit', null, 1);
    add('tapStandard', null, input.threadGroupCount);
  }

  const bomSubtotalUsd = items.reduce((s, i) => s + i.totalCostUsd, 0);

  const pctSum = (input.markupPct ?? 0) + (input.sgAndAPct ?? 0) + (input.profitPct ?? 0);
  const toolingCostUsd = bomSubtotalUsd * (1 + pctSum);

  const toolingCostPerPartUsd =
    input.annualVolume !== null &&
    input.annualVolume > 0 &&
    input.productionLifeYears !== null &&
    input.productionLifeYears > 0
      ? toolingCostUsd / (input.annualVolume * input.productionLifeYears)
      : null;

  const estimatedToolBuildHours = estimateToolBuildHours(input);

  const warnings = [SCOPE_WARNING];
  if (missingComponents.length > 0) {
    warnings.push(
      `Real tooling components with no cost on file (sm_lookup_tooling_component_costs), so not included: ${missingComponents.join(', ')}.`,
    );
  }
  if (estimatedToolBuildHours > 0) {
    warnings.push(
      `An estimated ${estimatedToolBuildHours.toFixed(1)} real toolmaker hours (design/CNC/grinding/wire-EDM/` +
        `assembly/debug/rework, from sm_reference_data's real per-die-block figures) are needed to build this die. ` +
        `No toolroom labor rate exists on file for any location, so this hours estimate is NOT priced into the ` +
        `figure above — the true tooling cost is materially higher.`,
    );
  }

  return {
    items,
    bomSubtotalUsd,
    toolingCostUsd,
    toolingCostPerPartUsd,
    missingComponents,
    estimatedToolBuildHours,
    warnings,
  };
}

export function progressiveDieToolingDataGap(
  machineClass: string,
  result: Pick<
    ProgressiveDieToolingResult,
    'toolingCostPerPartUsd' | 'bomSubtotalUsd' | 'estimatedToolBuildHours'
  >,
): RouteDataGap | null {
  if (result.bomSubtotalUsd <= 0) return null;
  const process =
    machineClass === 'progressive_die_press' ? 'Progressive Die' : 'Tandem Press';

  if (result.toolingCostPerPartUsd === null) {
    return {
      process,
      machineClass,
      reason:
        "Real tooling cost was computed but could not be amortised into a per-part cost — this part's " +
        'annual volume or production life is unresolved.',
    };
  }
  if (result.estimatedToolBuildHours > 0) {
    return {
      process,
      machineClass,
      reason:
        `${result.estimatedToolBuildHours.toFixed(1)} real toolmaker build hours are required for this die and ` +
        `have no priced toolroom labor rate on file (see progressive-die-tooling-engine.ts) — this route's ` +
        `total cost is a real, itemized lower bound, not the complete tooling investment.`,
    };
  }
  return null;
}

export function buildProgressiveDieToolingLine(
  machineClass: 'progressive_die_press' | 'tandem_press',
  result: ProgressiveDieToolingResult,
): ProcessLineCost[] {
  if (result.bomSubtotalUsd <= 0 || result.toolingCostPerPartUsd === null) return [];
  const process =
    machineClass === 'progressive_die_press'
      ? 'Progressive Die Tooling (amortized)'
      : 'Tandem Press Stage Tooling (amortized)';
  return [
    {
      process,
      setupCost: 0,
      runCost: result.toolingCostPerPartUsd,
      totalCost: result.toolingCostPerPartUsd,
      cycleTimeMin: 0.01 / 60,
      setupTimeMin: 0,
      hourlyRate: 0,
      rateSource: 'tooling_amortization',
      machineClass,
      machineName: null,
      commodityCode: null,
    } as ProcessLineCost,
  ];
}
