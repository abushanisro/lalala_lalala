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

export interface SheetKnown {
  thicknessMm: number;
  flatAreaMm2: number;
  bendCount: number;
  areaMethod: string | null;
  hasFlatRectangle: boolean;
  hasFlatOutline: boolean;
  drawingOnly: boolean;
  drawingStock: { form: string | null; stated: string | null } | null;
  drawingFlatWhy: string | null;
}

const SHEET_STOCK = new Set(['sheet', 'plate', 'flat_bar']);

const clause = (text: string): string =>
  (text.charAt(0).toLowerCase() + text.slice(1)).trim().replace(/\.$/, '');

const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v : null;

export function sheetKnownOf(
  item: { file3dPath?: string | null; fileStepPath?: string | null },
  summary: unknown,
  thicknessMm: number,
  flatAreaMm2: number,
  bendCount: number,
): SheetKnown {
  const s = (typeof summary === 'object' && summary !== null ? summary : {}) as Record<
    string,
    unknown
  >;
  const sheet =
    typeof s.drawingSheet === 'object' && s.drawingSheet !== null
      ? (s.drawingSheet as {
          stock?: { form?: unknown; stated?: unknown };
          flatWhy?: unknown;
        })
      : null;
  const outline = s.flatPatternOutlinePointsMm;
  const flatWhy = text(sheet?.flatWhy);
  return {
    thicknessMm,
    flatAreaMm2,
    bendCount,
    areaMethod: text(s.flatPatternAreaMethod),
    hasFlatRectangle:
      Number(s.flatPatternBoundingLengthMm) > 0 &&
      Number(s.flatPatternBoundingWidthMm) > 0,
    hasFlatOutline: Array.isArray(outline) && outline.length >= 3,
    drawingOnly: !item.file3dPath && !item.fileStepPath,
    drawingStock: sheet?.stock
      ? { form: text(sheet.stock.form), stated: text(sheet.stock.stated) }
      : null,
    drawingFlatWhy: flatWhy ? clause(flatWhy) : null,
  };
}

export function unknownSheetReason(s: SheetKnown): string | null {
  const stock = s.drawingStock;
  if (
    s.drawingOnly &&
    !(s.flatAreaMm2 > 0) &&
    stock?.form != null &&
    !SHEET_STOCK.has(stock.form)
  )
    return `the drawing does not show a part cut from sheet: it states ${stock.stated ?? 'no sheet, plate or flat bar'} as the stock, and ${s.drawingFlatWhy ?? 'no view is the flat blank'}`;
  if (!(s.thicknessMm > 0))
    return s.drawingOnly
      ? 'the sheet thickness is not known: the drawing states none and no view of the blank was measured'
      : 'the sheet thickness is not known: it was not measured from the model';
  if (!(s.flatAreaMm2 > 0))
    return s.drawingOnly
      ? `the flat blank is not known: ${s.drawingFlatWhy ?? 'no view on the drawing is the flat blank'}`
      : 'the flat blank is not known: it was not unfolded from the model';
  const unfoldFailed =
    s.bendCount > 0 &&
    (s.areaMethod != null
      ? s.areaMethod.includes('dominant_face_only')
      : !s.drawingOnly && !s.hasFlatRectangle && !s.hasFlatOutline);
  return unfoldFailed
    ? `the bent part was not unfolded: only its largest face was measured (${Math.round(s.flatAreaMm2).toLocaleString('en-US')} mm²), which leaves out its flanges, so its blank is not known`
    : null;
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
