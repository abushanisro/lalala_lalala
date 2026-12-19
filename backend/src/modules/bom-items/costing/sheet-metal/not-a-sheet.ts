import { computeSustainability } from '../shared/core/cost-engine';
import {
  NOT_A_SHEET_CAUSES,
  NOT_A_SHEET_RATIO,
  SHEET_WARN_RATIO,
  sheetShare,
} from '../shared/physics/sheet-share';

import type { CostSummaryDto, ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { RouteResultDto } from '../../dto/route-comparison.dto';

export const SHEET_METAL_PROCESS_GROUP = 'Sheet Metal';
export const SHEET_METAL_NOT_COSTED = `${SHEET_METAL_PROCESS_GROUP} cannot be costed`;
export const NOT_A_SHEET_ROUTE_ID = 'sheet_metal_not_a_sheet';

export interface PlainSheetMeasure {
  ratio: number;
  refuse: string | null;
  warn: string | null;
}

export function plainSheetMeasure(
  partVolumeMm3: number | null | undefined,
  flatAreaMm2: number | null | undefined,
  thicknessMm: number | null | undefined,
): PlainSheetMeasure | null {
  const share = sheetShare(partVolumeMm3, flatAreaMm2, thicknessMm, 'flat');
  if (!share) return null;
  const { ratio, found } = share;
  if (ratio > NOT_A_SHEET_RATIO)
    return {
      ratio,
      refuse: `the part is not cut and bent from one sheet: ${found}; ${NOT_A_SHEET_CAUSES}`,
      warn: null,
    };
  if (ratio > SHEET_WARN_RATIO)
    return {
      ratio,
      refuse: null,
      warn: `Not all of the part is sheet: ${found}. The quote prices that sheet; ${NOT_A_SHEET_CAUSES}.`,
    };
  return { ratio, refuse: null, warn: null };
}

export function notASheetLine(reason: string): ProcessLineCost {
  return {
    process: SHEET_METAL_PROCESS_GROUP,
    processGroup: SHEET_METAL_PROCESS_GROUP,
    processRoute: SHEET_METAL_PROCESS_GROUP,
    operation: SHEET_METAL_PROCESS_GROUP,
    setupCost: 0,
    runCost: 0,
    totalCost: 0,
    cycleTimeMin: 0,
    hourlyRate: 0,
    rateSource: 'no_db_rate',
    machineClass: 'sheet_metal',
    machineName: null,
    commodityCode: null,
    labourRate: null,
    physicsGap: {
      gapType: 'unsupported_operation',
      process: SHEET_METAL_PROCESS_GROUP,
      machineClass: 'sheet_metal',
      reason,
    },
  };
}

export function notASheetCostSummary(input: {
  reason: string;
  materialGrade: string | null;
  materialCostPerKg: number;
  materialSource: 'db' | 'default';
  batchSize: number;
  warnings: string[];
  ratesSource: string;
}): CostSummaryDto {
  const processLines = [notASheetLine(input.reason)];
  return {
    materialCost: 0,
    materialGrade: input.materialGrade ?? 'Unknown',
    grossWeightKg: 0,
    materialCostPerKg: input.materialCostPerKg,
    materialSource: input.materialSource,
    materialNotCosted: `${SHEET_METAL_NOT_COSTED}: ${input.reason}`,
    processLines,
    totalProcessCost: 0,
    totalCost: 0,
    cycleTimes: {
      laserMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 0,
    },
    batchSize: input.batchSize,
    family: 'sheet_metal',
    sustainability: computeSustainability(
      input.materialGrade,
      input.materialCostPerKg,
      0,
      0,
      input.batchSize,
      processLines,
    ),
    warnings: [...input.warnings, `${SHEET_METAL_NOT_COSTED}: ${input.reason}`],
    ratesSource: input.ratesSource,
  };
}

export function notASheetRoute(reason: string, ratesSource: string): RouteResultDto {
  return {
    routeId: NOT_A_SHEET_ROUTE_ID,
    routeLabel: SHEET_METAL_PROCESS_GROUP,
    processFamily: 'cutting',
    toolingVolumeNote: null,
    autoRoutable: true,
    processLines: [],
    materialCost: 0,
    abrasiveCost: 0,
    totalProcessCost: 0,
    totalCost: null,
    isFeasible: false,
    dataComplete: false,
    dataGaps: [],
    cycleTimes: {
      cuttingMin: 0,
      pressBrakeMin: 0,
      tappingMin: 0,
      deburrMin: 0,
      totalMin: 0,
    },
    badges: { lowestCost: false, fastest: false, bestQuality: false },
    capability: {
      cuttingCapable: false,
      pressBrakeCapable: false,
      overallCapable: false,
      confidence: 'high',
      estimatedTonnage: null,
      reasonCodes: [],
      warnings: [reason],
    },
    warnings: [],
    ratesSource,
  };
}
